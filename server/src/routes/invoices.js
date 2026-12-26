const express = require('express');
const router = express.Router();
const c = require('../controllers/invoiceController');
const { authenticate, requireRole, requireDeleter } = require('../middleware/auth');
const xero = require('../utils/xero');
const invoiceDoc = require('../services/invoiceDocument');
const { onJobStatusChanged } = require('../utils/jobCompleteNotify');
const { findJobType } = require('../services/jobTypes');

// The customer's online copy, before sign-in (controllers/publicInvoiceController).
const publicInvoice = require('../controllers/publicInvoiceController');
router.get('/public/:token', publicInvoice.publicGet);
router.get('/public/:token/pdf', publicInvoice.publicPdf);
// Pay by card (Kyle, 27/12/2026): a Stripe-hosted checkout for what's owing,
// plus the card surcharge (services/stripePayments.js).
router.post('/public/:token/pay', async (req, res) => {
  const cards = require('../services/stripePayments');
  try {
    res.json(await cards.startCheckout(req.params.token));
  } catch (err) {
    if (err instanceof cards.CardError) return res.status(err.status).json({ error: err.message });
    console.error('[stripe] checkout failed:', err.message);
    res.status(500).json({ error: 'Could not start the card payment' });
  }
});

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
// What the customer will see, before it's sent (Kyle, 26/12/2026): the online
// copy and the email, a draft's included. Nothing is sent or changed.
// The email to show in the compose box before sending, from a template
// (default, or the one picked), filled in for this invoice.
router.get('/:id/email-preview', async (req, res) => {
  try {
    const found = await invoiceDoc.current(req.params.id);
    if (!found) return res.status(404).json({ error: 'Invoice not found' });
    const theme = await require('../utils/documentThemes').getThemeById(found.inv.theme_id);
    const ie = require('../services/invoiceEmail');
    const draft = await ie.draftEmail(found.inv, theme, { templateId: req.query.templateId || null, userId: req.user?.id });
    const { booking } = await ie.composeEmail(found.inv, theme, { subject: draft.subject, body: draft.body });
    res.json({ ...draft, category: found.inv.is_deposit ? 'deposit_invoice' : 'invoice', booking_link: !!booking });
  } catch (err) {
    console.error('[invoices] email preview failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});
router.get('/:id/preview', async (req, res) => {
  try {
    const found = await invoiceDoc.current(req.params.id);
    if (!found) return res.status(404).json({ error: 'Invoice not found' });
    const theme = await require('../utils/documentThemes').getThemeById(found.inv.theme_id);
    const online = require('../controllers/publicInvoiceController').view(found.inv, found.items, theme);
    const mail = await require('../services/invoiceEmail').composeEmail(found.inv, theme);
    res.json({ online, email: { to: mail.to || null, subject: mail.subject, html: mail.html, booking_link: !!mail.booking } });
  } catch (err) {
    console.error('[invoices] preview failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});
router.post('/:id/email', c.sendEmail);
router.delete('/:id', requireDeleter, c.remove);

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
  // A deposit paid is the start of the job, not the end of it.
  if (inv.job_id && !inv.is_deposit) {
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

// Push this invoice to Xero. Xero follows the app (Kyle, 26/12/2026): a draft
// here goes as a draft there; one already sent here goes approved (awaiting
// payment). Sending a draft that's already in Xero approves it there
// (services/invoiceXeroStatus.js). Pushing again updates a Xero draft.
//
// Which sales account the revenue goes to is chosen per invoice (Kyle,
// 23/12/2026: Building by default, or Dekker Hire, HVAC, Landscaping), so
// Xero can report revenue by trade. Every line of the invoice uses it.
router.put('/:id/xero-account', async (req, res) => {
  try {
    const raw = req.body?.account_code;
    const code = raw == null || String(raw).trim() === '' ? null : String(raw).trim();
    if (code && !/^[A-Za-z0-9._-]{1,20}$/.test(code)) return res.status(400).json({ error: 'Not an account code' });
    const { rows: [row] } = await pool.query(
      `UPDATE invoices SET xero_account_code=$1, updated_at=NOW() WHERE id=$2 RETURNING id, xero_account_code`, [code, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Invoice not found' });
    res.json(row);
  } catch (err) { console.error('[invoices] set Xero account failed:', err.message); res.status(500).json({ error: 'Server error' }); }
});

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

    // The invoice's own sales account, else its job type's, else the default.
    // One that isn't the default is checked against Xero's chart first, so an
    // account that was archived or never added there gets a plain answer,
    // not Xero's.
    const jobType = await findJobType(inv.job_type);
    const accountCode = inv.xero_account_code || jobType?.xero_sales_account_code || conn.defaultAccountCode;
    if (accountCode !== conn.defaultAccountCode) {
      const accounts = await xero.listAccounts();
      const acct = (accounts || []).find(a => a.code === accountCode);
      if (!acct || String(acct.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') {
        return res.status(400).json({
          error: `Sales account ${accountCode}${inv.xero_account_code ? '' : ` (the default for ${jobType.name} jobs)`} isn't an active account in Xero. Add it to Xero's chart of accounts, or pick another ${inv.xero_account_code ? 'on the invoice' : 'on the invoice or the job type'}.`,
        });
      }
    }

    // Once it has been approved (or paid, or voided) in Xero, it is Xero's:
    // changing it from here would rewrite an invoice the customer may have.
    if (inv.xero_invoice_id) {
      const existing = await xero.getInvoice(inv.xero_invoice_id).catch(() => null);
      const status = String(existing?.status || '').toUpperCase();
      // Deleted in Xero (say, deleted here and then put back from the recycle
      // bin): pushed again, it goes as a new draft.
      if (status === 'DELETED') inv.xero_invoice_id = null;
      else if (existing && !['DRAFT', 'SUBMITTED'].includes(status)) {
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
      // The app's number is the Xero number, as Tradify's was (Kyle,
      // 23/12/2026), so the customer, the app and Xero all say the same thing.
      // A draft pushed earlier under Xero's own number takes the app's on its
      // next push. The job goes in the reference.
      invoiceNumber: number,
      // A deposit says so in Xero too, with the quote it's for.
      reference: inv.is_deposit
        ? ['Deposit invoice', job, inv.quote_number ? `QT-${String(inv.quote_number).padStart(4, '0')}` : ''].filter(Boolean).join(' ')
        : (job || undefined),
      lineItems: items.map(item => ({
        description: item.description,
        quantity: parseFloat(item.quantity),
        unitAmount: Number(item.unit_price) / 100,
        accountCode,
        taxType: conn.defaultTaxType,
      })),
      status: require('../services/invoiceXeroStatus').xeroStatusFor(inv.status),
    };
    if (inv.status === 'cancelled') return res.status(400).json({ error: 'This invoice is cancelled, so it isn\'t sent to Xero.' });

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
  if (messages.some(m => /unique/i.test(m || ''))) {
    return `Xero already has an invoice with this number (likely one from Tradify). Raise "Next invoice number" in Settings > Integrations above the last number used in Xero, then push again. Xero said: ${messages.filter(Boolean).join('; ')}`;
  }
  if (messages.length) return `Xero said: ${messages.filter(Boolean).join('; ')}`;
  if (body?.Detail || body?.detail) return `Xero said: ${body.Detail || body.detail}`;
  return err?.message || null;
}

module.exports = router;
module.exports.applyInvoicePayment = applyInvoicePayment;
module.exports.settleInvoice = settleInvoice;
