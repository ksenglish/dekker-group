// Scanned supplier bills to Xero, as bills (accounts payable), so the office
// stops typing them into Xero by hand and only matches the payment in the
// bank feed (Kyle, 23/12/2026).
//
// When: never on its own. A scanned bill waits in the app (on its job, when
// it's for one) until someone in the office approves it; approving it sends
// it to Xero there and then. Who approved it and when is kept.
//
// What goes: a scanned document the scanner read as an invoice becomes a
// Xero bill (ACCPAY); one read as a credit note becomes a supplier credit
// note (ACCPAYCREDIT). Statements, remittances and anything it couldn't tell
// stay out: a statement lists invoices that are sent on their own, so sending
// it too would count the same money twice. Labour never comes through here;
// payroll is Smartly's.
//
// Which expense account a line goes to, first that applies:
//   1. the job the line was placed on: that job's type's expense account;
//   2. the job the whole document is on: that job's type's;
//   3. the default expense account in Settings > Integrations.
//
// Never twice:
//   - a document sent before updates the same Xero bill, while that is still
//     a draft (or awaiting approval) in Xero; once approved, it's Xero's;
//   - before making a new one, Xero is searched for the same supplier's bill
//     with the same number, which is how one entered by hand before this
//     existed is found. That one is linked, not overwritten or copied.
//   - two sends of one document at once: the second is turned away.
const pool = require('../db/pool');
const xero = require('../utils/xero');
const fileStore = require('./fileStore');
const { findJobType } = require('./jobTypes');

class BillError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const KIND = { invoice: 'bill', credit_note: 'credit_note' };

// Kyle's default for bills not on a job (23/12/2026). Its code isn't known
// here, so it's found by name in Xero's chart while the setting is empty.
const DEFAULT_EXPENSE_NAME = 'Purchases - Building';
const sameName = (a, b) => String(a || '').toLowerCase().replace(/[\s\u2013\u2014-]+/g, ' ').trim()
  === String(b || '').toLowerCase().replace(/[\s\u2013\u2014-]+/g, ' ').trim();
function defaultExpenseByName(accounts) {
  return (accounts || []).find(a => sameName(a.name, DEFAULT_EXPENSE_NAME)
    && String(a.status || 'ACTIVE').toUpperCase() === 'ACTIVE')?.code || null;
}

// When the bill is due in Xero (Kyle, 23/12/2026): the due date printed on
// it, as the scan read it (a sub-contractor due in 3 days stays due in 3
// days); with none, like Bunnings, the 20th of the month after its date.
function dueDate(isoDate, printed = null) {
  // A printed date before the bill's own is a misread, so it isn't trusted.
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(printed || '')) && printed >= isoDate) return printed;
  const d = new Date(`${isoDate}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 20)).toISOString().slice(0, 10);
}

const num = v => {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

async function loadScan(id) {
  const { rows: [scan] } = await pool.query(
    `SELECT s.id, s.supplier, s.supplier_gst_number, s.invoice_number, s.invoice_date, s.created_at,
            s.document_type, s.gst_treatment, s.parsed_items, s.job_id, s.mime_type,
            s.storage_key, (s.document_base64 IS NOT NULL) AS has_inline,
            s.xero_bill_id, s.xero_bill_kind, j.type AS job_type,
            to_char(s.due_date, 'YYYY-MM-DD') AS due_date
       FROM job_cost_scans s LEFT JOIN jobs j ON j.id = s.job_id
      WHERE s.id = $1`, [id]);
  return scan || null;
}

// The document's lines. Usually those the scan read, kept on the scan. But a
// bill scanned straight onto a job (the job's Costs tab, or emailed in by the
// Gmail script) keeps its lines only as the job's cost lines, so for those
// the bill is built from them (Kyle, 23/12/2026: Approve said no lines were
// read while the job showed them). Each keeps the job it is on, for its
// expense account.
async function documentLines(scan) {
  const read = (Array.isArray(scan.parsed_items) ? scan.parsed_items : [])
    .filter(i => i && String(i.description || '').trim() && num(i.unit_price) !== null);
  if (read.length) return read;
  const { rows } = await pool.query(
    `SELECT c.description, c.quantity, c.unit_price, j.type AS job_type
       FROM job_costs c LEFT JOIN jobs j ON j.id = c.job_id
      WHERE c.scan_id = $1
      ORDER BY c.sort_order, c.created_at`, [scan.id]);
  return rows
    .filter(c => String(c.description || '').trim())
    .map(c => ({
      description: c.description,
      quantity: num(c.quantity) ?? 1,
      unit_price: Number(c.unit_price || 0) / 100, // stored in cents
      job_type: c.job_type || null,
    }));
}

// Each line's expense account, per the order at the top.
async function lineAccounts(scan, items, defaultCode) {
  const { rows: placed } = await pool.query(
    `SELECT p.line_index, j.type AS job_type
       FROM scan_line_placements p JOIN jobs j ON j.id = p.job_id
      WHERE p.scan_id = $1 AND p.destination = 'job'`, [scan.id]);
  const typeCache = new Map();
  const accountOf = async name => {
    if (!name) return null;
    if (!typeCache.has(name)) typeCache.set(name, (await findJobType(name))?.xero_expense_account_code || null);
    return typeCache.get(name);
  };
  const byLine = new Map(placed.map(p => [p.line_index, p.job_type]));
  const docAccount = await accountOf(scan.job_type);
  return Promise.all(items.map(async (item, i) =>
    (await accountOf(item.job_type || byLine.get(i))) || docAccount || defaultCode || null));
}

// The Xero body for a document, and what it needs checking against Xero.
async function buildBody(scan, conn, contactId) {
  const kind = KIND[scan.document_type];
  const items = await documentLines(scan);
  if (!items.length) throw new BillError('This document has no lines, on it or on its job, so there is nothing to send.');

  const accounts = await lineAccounts(scan, items, conn.defaultExpenseAccountCode);
  if (accounts.some(a => !a)) {
    throw new BillError(`Set a default expense account in Settings > Integrations first (or one on the job's type). No "${DEFAULT_EXPENSE_NAME}" account was found in Xero to use instead.`);
  }

  // A DATE column arrives as local midnight: read its local day, or a server
  // on NZ time would date every bill the day before.
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const date = scan.invoice_date ? ymd(new Date(scan.invoice_date)) : new Date(scan.created_at).toISOString().slice(0, 10);
  // A credit note's lines are read as negative; Xero wants a credit note's
  // amounts positive. A refund line on an ordinary bill stays negative.
  const sign = kind === 'credit_note' ? -1 : 1;
  const lineItems = items.map((i, n) => ({
    description: String(i.description).slice(0, 4000),
    quantity: num(i.quantity) ?? 1,
    unitAmount: Math.round(sign * num(i.unit_price) * 100) / 100,
    accountCode: accounts[n],
    taxType: conn.defaultPurchaseTaxType,
  }));
  const common = {
    contact: { contactID: contactId },
    date,
    // As the scan read them: ex-GST, unless the document's prices were
    // GST-inclusive (receipts), so the bill's total is the document's.
    lineAmountTypes: scan.gst_treatment === 'inclusive' ? 'Inclusive' : 'Exclusive',
    lineItems,
    // Approved in the app means ready to pay: awaiting payment in Xero, so it
    // matches in the bank feed (Kyle, 23/12/2026). Draft only if set so.
    status: conn.billStatus === 'DRAFT' ? 'DRAFT' : 'AUTHORISED',
    reference: 'From Dekker App',
  };
  const body = kind === 'credit_note'
    ? { ...common, type: 'ACCPAYCREDIT', creditNoteNumber: scan.invoice_number }
    : { ...common, type: 'ACCPAY', invoiceNumber: scan.invoice_number, dueDate: dueDate(date, scan.due_date) };
  return { kind, body, accountCodes: [...new Set(accounts)] };
}

async function supplierContact(scan) {
  const { rows: [supplier] } = await pool.query(
    'SELECT id, gst_number, xero_contact_id FROM suppliers WHERE LOWER(name) = LOWER($1)', [scan.supplier.trim()]);
  if (supplier?.xero_contact_id) return supplier.xero_contact_id;
  const contact = await xero.findOrCreateSupplierContact({
    name: scan.supplier.trim(), gstNumber: supplier?.gst_number || scan.supplier_gst_number || null,
  });
  if (supplier) await pool.query('UPDATE suppliers SET xero_contact_id = $1 WHERE id = $2', [contact.contactID, supplier.id]);
  return contact.contactID;
}

async function attachDocument(scan, kind, id) {
  if (!scan.storage_key && !scan.has_inline) return false;
  try {
    const { rows: [row] } = await pool.query('SELECT document_base64 FROM job_cost_scans WHERE id = $1', [scan.id]);
    const bytes = await fileStore.readBytes({ key: scan.storage_key, inline: row?.document_base64 });
    const ext = /pdf/i.test(scan.mime_type || 'application/pdf') ? 'pdf' : (String(scan.mime_type).split('/')[1] || 'jpg');
    const name = `${scan.supplier} ${scan.invoice_number}`.replace(/[^A-Za-z0-9 ._-]+/g, '').trim().slice(0, 80) || 'bill';
    await xero.attachToSupplierDocument(kind, id, `${name}.${ext}`, bytes);
    return true;
  } catch (err) {
    // Most often a connection made before attachments were asked for. The
    // bill is in; the PDF can be added in Xero, or after reconnecting.
    console.warn(`[xero bills] couldn't attach the document to ${id}:`, err?.response?.statusCode || err.message);
    return false;
  }
}

// Sends one scanned document. Returns what happened, for the button.
async function send(scanId, approvedBy = null) {
  const lock = await pool.connect();
  try {
    const { rows: [{ ok }] } = await lock.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [`xero-bill:${scanId}`]);
    if (!ok) throw new BillError('This document is already being sent to Xero.', 409);
    try {
      return await sendLocked(scanId, approvedBy);
    } finally {
      await lock.query('SELECT pg_advisory_unlock(hashtext($1))', [`xero-bill:${scanId}`]);
    }
  } finally { lock.release(); }
}

async function sendLocked(scanId, approvedBy) {
  const scan = await loadScan(scanId);
  if (!scan) throw new BillError('Document not found', 404);
  if (!KIND[scan.document_type]) {
    const what = { statement: 'a statement', remittance: 'a remittance advice', other: 'not a bill' }[scan.document_type]
      || 'not clearly a bill or credit note';
    throw new BillError(`This document is ${what}, so it doesn't go to Xero. Only supplier invoices and credit notes do.`);
  }
  if (!String(scan.supplier || '').trim()) throw new BillError("The supplier wasn't read off this document. Add it before sending.");
  if (!String(scan.invoice_number || '').trim()) {
    throw new BillError("The supplier's invoice number wasn't read off this document. Add it before sending, so Xero can't end up with it twice.");
  }

  const conn = await xero.getXeroConnection();
  if (!conn?.tenantId) throw new BillError('Xero is not connected');
  if (!conn.defaultPurchaseTaxType) throw new BillError('Set the GST rate for bills in Settings > Integrations first.');

  // Sent before: that bill, as long as Xero still lets it be changed.
  let existingId = null;
  if (scan.xero_bill_id) {
    const kind = scan.xero_bill_kind || KIND[scan.document_type];
    const there = await xero.getSupplierDocument(kind, scan.xero_bill_id).catch(() => null);
    const status = String(there?.status || '').toUpperCase();
    if (there && !['DRAFT', 'SUBMITTED'].includes(status)) {
      throw new BillError(`This bill is ${status === 'AUTHORISED' ? 'approved' : status.toLowerCase()} in Xero, so it can't be changed from here. Make any changes in Xero.`, 409);
    }
    if (there && status !== 'DELETED') existingId = scan.xero_bill_id;
  }

  const accounts = await xero.listAccounts();
  const settings = conn.defaultExpenseAccountCode ? conn
    : { ...conn, defaultExpenseAccountCode: defaultExpenseByName(accounts) };
  const contactId = await supplierContact(scan);
  const { kind, body, accountCodes } = await buildBody(scan, settings, contactId);

  for (const code of accountCodes) {
    const a = accounts.find(x => x.code === code);
    if (!a || String(a.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') {
      throw new BillError(`Expense account ${code} isn't an active account in Xero. Add it there, or change the default in Settings > Integrations or on the job type.`);
    }
  }

  // Not sent from here before: one already in Xero (entered by hand) is linked.
  if (!existingId) {
    const found = await xero.findSupplierDocuments({ kind, contactId, number: scan.invoice_number.trim() });
    const live = found.filter(f => !['DELETED', 'VOIDED'].includes(String(f.status).toUpperCase()));
    if (live.length) {
      await pool.query(
        `UPDATE job_cost_scans SET xero_bill_id=$1, xero_bill_kind=$2, xero_bill_status=$3,
                xero_bill_linked=true, xero_bill_sent_at=NOW() WHERE id=$4`,
        [live[0].id, kind, live[0].status, scan.id]);
      await stampApproval(scan.id, approvedBy);
      return { result: 'linked', xero_bill_id: live[0].id, status: live[0].status, kind };
    }
  }

  const saved = await xero.saveSupplierDocument(kind, body, existingId);
  const attached = existingId ? null : await attachDocument(scan, kind, saved.id);
  await pool.query(
    `UPDATE job_cost_scans SET xero_bill_id=$1, xero_bill_kind=$2, xero_bill_status=$3, xero_bill_linked=false,
            xero_bill_sent_at=NOW(), xero_bill_attached=COALESCE($4, xero_bill_attached) WHERE id=$5`,
    [saved.id, kind, saved.status, attached, scan.id]);
  await stampApproval(scan.id, approvedBy);
  return { result: existingId ? 'updated' : 'created', xero_bill_id: saved.id, status: saved.status, kind, attached };
}

// The first approval is the one kept; sending again later doesn't rewrite it.
async function stampApproval(scanId, userId) {
  await pool.query(
    `UPDATE job_cost_scans SET xero_bill_approved_by = COALESCE(xero_bill_approved_by, $1),
            xero_bill_approved_at = COALESCE(xero_bill_approved_at, NOW()) WHERE id = $2`, [userId, scanId]);
}

module.exports = { send, BillError, dueDate, buildBody, DEFAULT_EXPENSE_NAME, defaultExpenseByName };
