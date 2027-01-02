// Payments reconciled in Xero reach the app (Kyle, 2/1/2027): "if a payment
// comes through and it's reconciled in Xero, that then should flow back
// through to the app and automatically change that invoice to paid."
//
// Xero's webhook (routes/xero-webhook.js) does it the moment Xero tells us.
// This is the back-up, for when the webhook isn't set up or a delivery is
// lost: every 30 minutes the open invoices the app pushed to Xero are looked
// up there, a few at a time, longest unchecked first, and whatever has been
// paid is recorded the same way the webhook records it (each Xero payment
// once; Paid in Xero is Paid here). It only reads from Xero.
const pool = require('../db/pool');
const xero = require('../utils/xero');

const EVERY = 30 * 60 * 1000;
// Well inside Xero's 60 calls a minute.
const BATCH = 40;
let running = false;

async function runXeroPaymentCheck({ limit = BATCH } = {}) {
  if (running) return null;
  running = true;
  try {
    const conn = await xero.getXeroConnection().catch(() => null);
    if (!conn?.tenantId) return { skipped: 'Xero not connected' };
    const { rows } = await pool.query(
      `SELECT id, xero_invoice_id FROM invoices
        WHERE xero_invoice_id IS NOT NULL AND status IN ('sent', 'overdue')
        ORDER BY xero_checked_at NULLS FIRST, created_at
        LIMIT $1`, [limit]);
    const { handleInvoiceEvent } = require('../routes/xero-webhook');
    let checked = 0, paid = 0;
    for (const r of rows) {
      try {
        await handleInvoiceEvent({ resourceId: r.xero_invoice_id });
        checked += 1;
        const { rows: [now] } = await pool.query('SELECT status FROM invoices WHERE id = $1', [r.id]);
        if (now?.status === 'paid') paid += 1;
      } catch (err) {
        console.error('[xero payments] checking an invoice failed:', err.message);
      }
      await pool.query('UPDATE invoices SET xero_checked_at = NOW() WHERE id = $1', [r.id]);
    }
    return { checked, paid };
  } finally { running = false; }
}

function startXeroPaymentCheck() {
  setTimeout(() => runXeroPaymentCheck().catch(() => {}), 5 * 60 * 1000).unref();
  setInterval(() => runXeroPaymentCheck().catch(err => console.error('[xero payments]', err.message)), EVERY).unref();
}

module.exports = { runXeroPaymentCheck, startXeroPaymentCheck };
