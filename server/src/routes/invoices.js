const express = require('express');
const router = express.Router();
const c = require('../controllers/invoiceController');
const { authenticate, requireRole, requireDeleter } = require('../middleware/auth');
const xero = require('../utils/xero');
const invoiceDoc = require('../services/invoiceDocument');
const { onJobStatusChanged } = require('../utils/jobCompleteNotify');

// The customer's online copy, before sign-in (controllers/publicInvoiceController).
const publicInvoice = require('../controllers/publicInvoiceController');
router.get('/public/:token', publicInvoice.publicGet);
router.get('/public/:token/pdf', publicInvoice.publicPdf);

router.use(authenticate);
// Admin only. This was office plus a tick box, which let the section be opened
// for one person at a time; it is now shut to everybody else outright. An
// invoice is what a customer has been billed and what they still owe, and that
// is not a thing to be handed round. requireRole('admin') is deliberate rather
// than requireRole('admin', 'office'): 'office' would also let sales and
// operations through, because requireRole normalises both to it.
router.use(requireRole('admin'));

router.get('/', c.list);
router.get('/:id', c.get);
router.put('/:id', c.update);
router.post('/:id/paid', c.markPaid);
router.get('/:id/pdf', c.downloadPdf);
router.post('/:id/email', c.sendEmail);

// Payments
const pool = require('../db/pool');

// Records a payment against an invoice and, once the cumulative total is
// met, marks the invoice paid and cascades the job to complete. Shared by
// the manual "record payment" route below and the Xero webhook, so both
// paths apply payments identically. `amountCents` is always integer cents;
// `xeroPaymentId` (if set) dedupes against Xero's webhook retry behaviour —
// a duplicate insert is silently skipped via the partial unique index.
async function applyInvoicePayment(invoiceId, { amountCents, method, reference, paidAt, recordedBy, xeroPaymentId }) {
  const { rows: [inv] } = await pool.query('SELECT * FROM invoices WHERE id=$1', [invoiceId]);
  if (!inv) return null;
  const { rows: [payment] } = await pool.query(
    `INSERT INTO invoice_payments (invoice_id, amount, method, reference, paid_at, recorded_by, xero_payment_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (xero_payment_id) WHERE xero_payment_id IS NOT NULL DO NOTHING
     RETURNING *`,
    [invoiceId, amountCents, method || 'bank_transfer', reference || null,
     paidAt || new Date().toISOString().split('T')[0], recordedBy || null, xeroPaymentId || null]
  );
  if (!payment) return null; // deduped — already recorded from a prior webhook delivery

  const { rows: [totals] } = await pool.query(
    'SELECT SUM(amount) AS paid FROM invoice_payments WHERE invoice_id=$1', [invoiceId]
  );
  if (parseInt(totals.paid) >= inv.total) await settleInvoice(inv);
  return payment;
}

// Marks an invoice paid and finishes its job. A payment that settles the
// invoice does this, and so does Xero saying it's paid (a credit note or an
// overpayment can settle it without the payments adding up here). From the
// Xero webhook there is no user behind it — the office is told either way,
// just without a name on it.
async function settleInvoice(inv) {
  if (inv.status === 'paid') return;
  await pool.query(`UPDATE invoices SET status='paid', paid_at=NOW(), updated_at=NOW() WHERE id=$1`, [inv.id]);
  if (inv.job_id) {
    await pool.query(`UPDATE jobs SET status='complete', updated_at=NOW() WHERE id=$1`, [inv.job_id]);
    await onJobStatusChanged({ jobId: inv.job_id, status: 'complete' });
  }
}

router.get('/:id/payments', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT p.*, u.name AS recorded_by_name FROM invoice_payments p
       LEFT JOIN users u ON u.id = p.recorded_by
       WHERE p.invoice_id=$1 ORDER BY p.paid_at DESC`,
      [req.params.id]
    );
    res.json(rows);
  } catch { res.status(500).json({ error: 'Server error' }); }
});
router.post('/:id/payments', async (req, res) => {
  const { amount, method, reference, paid_at } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: 'Amount is required' });
  try {
    const payment = await applyInvoicePayment(req.params.id, {
      amountCents: Math.round(amount * 100), method, reference, paidAt: paid_at, recordedBy: req.user.id,
    });
    if (!payment) return res.status(404).json({ error: 'Invoice not found' });
    res.status(201).json(payment);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
});
router.delete('/:id/payments/:payId', requireDeleter, async (req, res) => {
  try {
    await pool.query('DELETE FROM invoice_payments WHERE id=$1 AND invoice_id=$2', [req.params.payId, req.params.id]);
    res.json({ message: 'Deleted' });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// Push this invoice to Xero as a DRAFT (never auto-authorised — a bad push
// shouldn't finalise a real invoice in the customer's accounting system
// without a human reviewing it in Xero first). Pushing again updates that
// draft, as long as it is still a draft in Xero.
router.post('/:id/push-to-xero', async (req, res) => {
  try {
    const found = await invoiceDoc.current(req.params.id);
    if (!found) return res.status(404).json({ error: 'Invoice not found' });
    const { inv, items } = found;
    if (!inv.customer_id) return res.status(400).json({ error: 'Invoice has no customer' });
    if (!items.length) return res.status(400).json({ error: 'This invoice has no line items to send to Xero' });

    const conn = await xero.getXeroConnection();
    if (!conn?.tenantId) return res.status(400).json({ error: 'Xero is not connected' });
    if (!conn.defaultAccountCode || !conn.defaultTaxType) {
      return res.status(400).json({ error: 'Set a default Xero account code and tax rate in Settings → Integrations first' });
    }

    // Once it has been approved (or paid, or voided) in Xero, it is Xero's:
    // changing it from here would rewrite an invoice the customer may have.
    if (inv.xero_invoice_id) {
      const existing = await xero.getInvoice(inv.xero_invoice_id).catch(() => null);
      const status = String(existing?.status || '').toUpperCase();
      if (existing && !['DRAFT', 'SUBMITTED'].includes(status)) {
        return res.status(409).json({
          error: `This invoice is ${status.toLowerCase()} in Xero, so it can't be changed from here. Make any changes in Xero.`,
        });
      }
    }

    const { rows: [customer] } = await pool.query('SELECT * FROM customers WHERE id=$1', [inv.customer_id]);
    let xeroContactId = customer.xero_contact_id;
    if (!xeroContactId) {
      const contact = await xero.findOrCreateContact(customer);
      xeroContactId = contact.contactID;
      await pool.query('UPDATE customers SET xero_contact_id=$1 WHERE id=$2', [xeroContactId, customer.id]);
    }

    const number = invoiceDoc.invoiceNumber(inv);
    const job = invoiceDoc.jobNumber(inv);
    const invoiceBody = {
      type: 'ACCREC',
      contact: { contactID: xeroContactId },
      // The app's prices are before GST; said outright rather than left to
      // whatever the organisation's default happens to be.
      lineAmountTypes: 'Exclusive',
      date: xero.xeroDate(inv.created_at),
      dueDate: xero.xeroDate(inv.due_date) || undefined,
      // Xero numbers the invoice itself; the app's number and the job go in
      // the reference, which is what the customer quotes when they pay.
      reference: [number, job].filter(Boolean).join(' · '),
      lineItems: items.map(item => ({
        description: item.description,
        quantity: parseFloat(item.quantity),
        unitAmount: Number(item.unit_price) / 100,
        accountCode: conn.defaultAccountCode,
        taxType: conn.defaultTaxType,
      })),
      status: 'DRAFT',
    };

    const result = await xero.createOrUpdateInvoice(invoiceBody, inv.xero_invoice_id);

    // Xero works GST out line by line, the app on the subtotal, so the two can
    // be a cent or two apart. Worth knowing, not worth stopping for.
    const xeroTotal = Math.round(Number(result.total) * 100);
    if (Number.isFinite(xeroTotal) && xeroTotal !== Number(inv.total)) {
      console.warn(`[xero] ${number}: Xero's total ${xeroTotal} differs from the app's ${inv.total} (cents)`);
    }

    const { rows: [updated] } = await pool.query(
      `UPDATE invoices SET xero_invoice_id=$1, xero_invoice_number=$2, xero_synced_at=NOW(), updated_at=NOW()
       WHERE id=$3 RETURNING *`,
      [result.invoiceID, result.invoiceNumber, req.params.id]
    );
    res.json(updated);
  } catch (err) {
    console.error('Push to Xero failed:', err);
    res.status(502).json({ error: xeroError(err) || 'Failed to push invoice to Xero' });
  }
});

// What went wrong, in words: the SDK throws Xero's whole response, and the
// useful part is the validation messages inside it.
function xeroError(err) {
  const body = err?.response?.body || err?.body;
  const messages = [];
  for (const el of body?.Elements || body?.elements || []) {
    for (const v of el.ValidationErrors || el.validationErrors || []) messages.push(v.Message || v.message);
  }
  if (messages.length) return `Xero said: ${messages.filter(Boolean).join('; ')}`;
  if (body?.Detail || body?.detail) return `Xero said: ${body.Detail || body.detail}`;
  return err?.message || null;
}

module.exports = router;
module.exports.applyInvoicePayment = applyInvoicePayment;
module.exports.settleInvoice = settleInvoice;
