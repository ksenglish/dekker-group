// The customer's online copy of an invoice: /i/<token>, linked from the
// invoice email (Kyle, 23/12/2026). Like the online quote, but there is
// nothing to accept: it shows what is owed, what has been paid, and how to
// pay, with the PDF to download.
//
// No sign-in; the token is the key, as it is for quotes. A draft has not been
// sent, so its link shows nothing. Cost is never sent: the lines carry only
// what is on the PDF.
const pool = require('../db/pool');
const invoiceDoc = require('../services/invoiceDocument');
const { getThemeById } = require('../utils/documentThemes');
const { logActivity } = require('../utils/activity');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function byToken(token) {
  if (!UUID.test(String(token || ''))) return null;
  const { rows: [row] } = await pool.query(
    `SELECT id FROM invoices WHERE public_token = $1 AND status <> 'draft'`, [token]);
  if (!row) return null;
  return invoiceDoc.current(row.id);
}

const customerAddress = inv => [inv.customer_address_street, inv.customer_address_city,
  inv.customer_address_region, inv.customer_address_postcode].filter(Boolean).join(', ');

async function publicGet(req, res) {
  try {
    const found = await byToken(req.params.token);
    if (!found) return res.status(404).json({ error: 'Invoice not found' });
    const { inv, items } = found;
    const theme = await getThemeById(inv.theme_id);

    // Staff checking the link from the invoice page aren't the customer.
    if (req.query.preview !== '1' && !inv.viewed_at) {
      await pool.query('UPDATE invoices SET viewed_at = NOW() WHERE id = $1 AND viewed_at IS NULL', [inv.id]);
      await logActivity({
        type: 'invoice_viewed', entity_type: 'invoice', entity_id: inv.id,
        message: `Invoice ${invoiceDoc.invoiceNumber(inv)} viewed online by the customer`,
      }).catch(() => {});
    }

    // Pay by card, when Stripe is connected and it's owing (services/stripePayments.js).
    const card = await require('../services/stripePayments').offerFor(inv).catch(() => null);
    res.json({ ...view(inv, items, theme), card });
  } catch (err) {
    console.error('[invoice] public view failed -', err.message);
    res.status(500).json({ error: 'Server error' });
  }
}

// What the customer's online copy shows. Also the invoice's Preview, for
// staff, which shows a draft before it goes out (routes/invoices.js).
function view(inv, items, theme) {
  const total = Number(inv.total) || 0;
  const paid = Number(inv.amount_paid) || 0;
  const overdue = !['paid', 'cancelled'].includes(inv.status)
    && inv.due_date && new Date(inv.due_date) < new Date(new Date().toDateString());
  return {
    number: invoiceDoc.invoiceNumber(inv),
    is_deposit: !!inv.is_deposit,
    status: inv.status,
    is_overdue: !!overdue,
    issued_at: inv.created_at,
    due_date: inv.due_date,
    customer_name: inv.customer_name || '',
    customer_company: inv.customer_company || '',
    customer_address: customerAddress(inv),
    job_number: invoiceDoc.jobNumber(inv),
    job_address: inv.job_site_address || inv.job_freeform_address || '',
    line_items: items.map(i => ({
      description: i.description, quantity: Number(i.quantity), unit_price: Number(i.unit_price),
    })),
    subtotal: Number(inv.subtotal) || 0,
    gst: Number(inv.gst) || 0,
    total,
    amount_paid: paid,
    amount_owing: inv.status === 'cancelled' ? 0 : Math.max(0, total - paid),
    notes: inv.notes || '',
    payment_terms: (inv.quote_payment_terms ?? theme.paymentTerms) || '',
    company: {
      name: theme.companyName, contactDetails: theme.contactDetails, logo: theme.logoBase64,
      logoSize: theme.logoSize, logoPosition: theme.logoPosition, contactPosition: theme.contactPosition,
      gstNumber: theme.gstNumber || '',
    },
  };
}

async function publicPdf(req, res) {
  try {
    const found = await byToken(req.params.token);
    if (!found) return res.status(404).json({ error: 'Invoice not found' });
    const { buffer, filename } = await invoiceDoc.pdf(found.inv, found.items);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${filename}"` });
    res.send(buffer);
  } catch (err) {
    console.error('[invoice] public PDF failed -', err.message);
    res.status(500).json({ error: 'PDF generation failed' });
  }
}

module.exports = { publicGet, publicPdf, view };
