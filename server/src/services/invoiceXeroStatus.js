// Xero follows the app (Kyle, 26/12/2026): an invoice is a draft in Xero only
// while it is a draft in the app. Once it is sent (emailed, or marked sent or
// paid by hand), the invoice already pushed to Xero is approved there, so it
// shows as Awaiting payment and matches in the bank feed. This replaces the
// 24/12 set-up of pushing drafts and approving them in Xero.
//
// Never stops the app: if Xero can't be reached, the reason is logged on the
// invoice's activity and pushing again (routes/invoices.js) approves it.
const pool = require('../db/pool');
const xero = require('../utils/xero');
const { logActivity } = require('../utils/activity');

const APP_APPROVED = ['sent', 'paid', 'overdue'];

// The Xero status an invoice should have, from its status in the app.
const xeroStatusFor = appStatus => (APP_APPROVED.includes(String(appStatus || '')) ? 'AUTHORISED' : 'DRAFT');

async function approveInXero(invoiceId) {
  const { rows: [inv] } = await pool.query(
    'SELECT id, status, invoice_number, xero_invoice_id FROM invoices WHERE id = $1', [invoiceId]);
  if (!inv?.xero_invoice_id) return { skipped: 'not in Xero yet' };
  if (xeroStatusFor(inv.status) !== 'AUTHORISED') return { skipped: 'still a draft in the app' };
  const number = inv.invoice_number ? `INV-${String(inv.invoice_number).padStart(4, '0')}` : `INV-${String(inv.id).slice(0, 8).toUpperCase()}`;
  try {
    const existing = await xero.getInvoice(inv.xero_invoice_id);
    const status = String(existing?.status || '').toUpperCase();
    if (!['DRAFT', 'SUBMITTED'].includes(status)) return { skipped: `already ${status.toLowerCase() || 'gone'} in Xero` };
    await xero.createOrUpdateInvoice({ invoiceID: inv.xero_invoice_id, status: 'AUTHORISED' }, inv.xero_invoice_id);
    await pool.query('UPDATE invoices SET xero_synced_at = NOW() WHERE id = $1', [inv.id]);
    await logActivity({ type: 'invoice_xero_approved', entity_type: 'invoice', entity_id: inv.id,
      message: `${number} approved in Xero (awaiting payment), as it has been sent` }).catch(() => {});
    return { approved: true };
  } catch (err) {
    console.error(`[xero] approving ${number} failed:`, err.message);
    await logActivity({ type: 'invoice_xero_approve_failed', entity_type: 'invoice', entity_id: inv.id,
      message: `${number} could not be approved in Xero (${String(err.message || 'no answer').slice(0, 200)}). Push it to Xero again to approve it.` }).catch(() => {});
    return { error: err.message };
  }
}

module.exports = { approveInXero, xeroStatusFor };
