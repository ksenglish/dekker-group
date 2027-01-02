// One invoice, everything a customer copy of it needs: the PDF that is
// downloaded, the one that is emailed, and the lines and totals pushed to
// Xero all come from here, so the three can't drift apart.
//
// Which lines are on an invoice. An invoice is billed from its job's line
// items, and until it goes out those can still change (a line fixed, one
// added), so a draft follows them and its totals are kept in step. Once it
// has been sent to the customer or pushed to Xero, the lines it went out with
// are kept on the invoice itself (line_items_snapshot), so editing the job
// afterwards can't change an invoice the customer already has.
const pool = require('../db/pool');
const { buildPDF } = require('../utils/pdf');
const { getThemeById } = require('../utils/documentThemes');

const GST_RATE = 0.15;

const invoiceNumber = inv => (inv.invoice_number
  ? `INV-${String(inv.invoice_number).padStart(4, '0')}`
  : `INV-${String(inv.id).slice(0, 8).toUpperCase()}`);

const jobNumber = inv => {
  if (inv.external_ref) return inv.external_ref;
  if (inv.job_number != null) return `JB${String(inv.job_number).padStart(5, '0')}`;
  return '';
};

const customerAddress = inv => [inv.customer_address_street, inv.customer_address_city,
  inv.customer_address_region, inv.customer_address_postcode, inv.customer_address_country]
  .filter(Boolean).join(', ');

async function load(id, db = pool) {
  const { rows: [inv] } = await db.query(
    `SELECT i.*,
            c.name AS customer_name, c.email AS customer_email, c.company AS customer_company,
            c.contact_name AS customer_contact_name,
            c.phone AS customer_phone,
            c.address_street AS customer_address_street, c.address_city AS customer_address_city,
            c.address_region AS customer_address_region, c.address_postcode AS customer_address_postcode,
            c.address_country AS customer_address_country,
            j.job_number, j.external_ref, j.type AS job_type, j.site_address AS job_freeform_address,
            s.address AS job_site_address,
            q.payment_terms AS quote_payment_terms, q.terms_and_conditions AS quote_terms,
            q.quote_number AS quote_number,
            (SELECT d.invoice_number FROM invoices d WHERE d.id = i.deposit_invoice_id) AS deposit_invoice_number,
            COALESCE((SELECT SUM(amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0)::bigint AS amount_paid
       FROM invoices i
       LEFT JOIN customers c ON c.id = i.customer_id
       LEFT JOIN jobs j ON j.id = i.job_id
       LEFT JOIN customer_sites s ON s.id = j.site_id
       LEFT JOIN quotes q ON q.id = i.quote_id
      WHERE i.id = $1`, [id]);
  return inv || null;
}

// The lines this invoice bills, as { description, quantity, unit_price, product_id }.
async function billedLines(inv, db) {
  if (inv.job_id) {
    const { rows } = await db.query(
      `SELECT id, description, quantity, unit_price, product_id FROM line_items
        WHERE job_id = $1 AND quote_id IS NULL ORDER BY created_at, id`, [inv.job_id]);
    if (rows.length) return rows;
  }
  // An invoice converted from a quote on a job with no lines of its own.
  if (inv.quote_id) {
    const { rows } = await db.query(
      `SELECT id, description, quantity, unit_price, product_id FROM line_items
        WHERE quote_id = $1 ORDER BY created_at, id`, [inv.quote_id]);
    return rows;
  }
  return [];
}

// A final invoice drafted when its job was completed takes off the deposit
// the customer has paid (services/quoteAcceptance.js): one line, before GST,
// so the same sales account and GST treatment the deposit went in with.
function depositCredit(inv) {
  if (inv.is_deposit || !inv.deposit_invoice_id || !(Number(inv.deposit_credit) > 0)) return [];
  const dep = { id: inv.deposit_invoice_id, invoice_number: inv.deposit_invoice_number };
  return [{ description: `Less deposit paid (${invoiceNumber(dep)})`, quantity: 1,
    unit_price: -Number(inv.deposit_credit), product_id: null }];
}

// And the invoices raised on the job before it was completed (Kyle,
// 2/1/2027), a line each.
function priorCredits(inv) {
  if (inv.is_deposit || !Array.isArray(inv.prior_credits)) return [];
  return inv.prior_credits.filter(p => Number(p.amount) > 0).map(p => ({
    description: `Less already invoiced (${p.number})`, quantity: 1, unit_price: -Number(p.amount), product_id: null,
  }));
}

async function lines(inv, db = pool) {
  if (Array.isArray(inv.line_items_snapshot)) return inv.line_items_snapshot;
  const billed = await billedLines(inv, db);
  if (!billed.length) return billed;
  return [...billed, ...depositCredit(inv), ...priorCredits(inv)];
}

// Cents throughout, GST on the rounded subtotal: the way the app works an
// invoice out everywhere else.
function totalsOf(items) {
  const subtotal = items.reduce((s, i) => s + Math.round((parseFloat(i.quantity) || 0) * (Number(i.unit_price) || 0)), 0);
  const gst = Math.round(subtotal * GST_RATE);
  return { subtotal, gst, total: subtotal + gst };
}

// A draft's totals follow its lines. Returns the invoice as it now stands.
async function syncDraft(inv, items, db = pool) {
  if (Array.isArray(inv.line_items_snapshot) || !items.length) return inv;
  const t = totalsOf(items);
  if (t.subtotal === Number(inv.subtotal) && t.gst === Number(inv.gst) && t.total === Number(inv.total)) return inv;
  await db.query('UPDATE invoices SET subtotal=$1, gst=$2, total=$3, updated_at=NOW() WHERE id=$4',
    [t.subtotal, t.gst, t.total, inv.id]);
  return { ...inv, ...t };
}

// Keeps the lines the invoice goes out with. Idempotent: an invoice already
// frozen keeps what it was first sent with.
async function freeze(inv, items, db = pool) {
  if (Array.isArray(inv.line_items_snapshot)) return inv;
  const snapshot = items.map(i => ({
    description: i.description, quantity: Number(i.quantity), unit_price: Number(i.unit_price),
    product_id: i.product_id || null,
  }));
  const t = items.length ? totalsOf(items) : { subtotal: inv.subtotal, gst: inv.gst, total: inv.total };
  await db.query(
    `UPDATE invoices SET line_items_snapshot=$1, subtotal=$2, gst=$3, total=$4, updated_at=NOW() WHERE id=$5`,
    [JSON.stringify(snapshot), t.subtotal, t.gst, t.total, inv.id]);
  return { ...inv, ...t, line_items_snapshot: snapshot };
}

// Loads, brings a draft's totals up to date, and returns { inv, items }.
async function current(id) {
  let inv = await load(id);
  if (!inv) return null;
  const items = await lines(inv);
  inv = await syncDraft(inv, items);
  return { inv, items };
}

async function withProductImages(items) {
  const ids = items.map(i => i.product_id).filter(Boolean);
  if (!ids.length) return items;
  const { rows } = await pool.query('SELECT id, media_base64 FROM products WHERE id = ANY($1)', [ids]);
  const map = Object.fromEntries(rows.map(r => [r.id, r.media_base64]));
  return items.map(i => ({ ...i, media_base64: i.product_id ? (map[i.product_id] || null) : null }));
}

async function pdf(inv, items) {
  const theme = await getThemeById(inv.theme_id);
  const buffer = await buildPDF({
    type: 'Invoice',
    // A deposit says so at the top (Kyle, 23/12/2026).
    title: inv.is_deposit ? 'Deposit Invoice' : undefined,
    number: invoiceNumber(inv),
    customer: {
      name: inv.customer_name, company: inv.customer_company, email: inv.customer_email,
      phone: inv.customer_phone, address: customerAddress(inv),
    },
    jobNumber: jobNumber(inv),
    jobAddress: inv.job_site_address || inv.job_freeform_address || '',
    items: await withProductImages(items),
    subtotal: Number(inv.subtotal), gst: Number(inv.gst), total: Number(inv.total),
    amountPaid: Number(inv.amount_paid) || 0,
    status: inv.status,
    dueDate: inv.due_date,
    notes: inv.notes,
    paymentTerms: (inv.quote_payment_terms ?? theme.paymentTerms) || '',
    terms: (inv.quote_terms ?? theme.termsAndConditions) || '',
    issuedAt: inv.created_at,
    theme,
  });
  return { buffer, theme, filename: `${invoiceNumber(inv)}.pdf` };
}

module.exports = { load, lines, totalsOf, syncDraft, freeze, current, pdf, invoiceNumber, jobNumber };
