// Receives Xero's INVOICE/CONTACT webhook events. Mounted in index.js with a
// path-scoped express.raw() body parser (before the shared express.json())
// so the exact request bytes survive for HMAC signature verification.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const pool = require('../db/pool');
const xero = require('../utils/xero');
const { applyInvoicePayment, settleInvoice } = require('./invoices');
const invoiceDoc = require('../services/invoiceDocument');
const { logActivity } = require('../utils/activity');

async function handleInvoiceEvent(event) {
  const invoice = await xero.getInvoice(event.resourceId);
  if (!invoice) return;
  const { rows: [inv] } = await pool.query('SELECT id FROM invoices WHERE xero_invoice_id=$1', [invoice.invoiceID]);
  if (!inv) return; // an invoice not pushed from Dekker App — nothing to reconcile

  // Approved in Xero means it is going (or has gone) to the customer from
  // there: the app's copy stops being a draft, and its lines are kept as
  // they were pushed.
  const xeroStatus = String(invoice.status || '').toUpperCase();

  // Voided (or a draft deleted) in Xero: the app's invoice is Cancelled, and
  // stops showing as owed (Kyle, 23/12/2026). One already marked Paid in the
  // app is left alone — money has changed hands, and that needs a person.
  if (xeroStatus === 'VOIDED' || xeroStatus === 'DELETED') {
    const { rows: [was] } = await pool.query(
      `UPDATE invoices SET status = 'cancelled', updated_at = NOW()
        WHERE id = $1 AND status NOT IN ('paid', 'cancelled')
        RETURNING id`, [inv.id]);
    if (was) {
      await logActivity({
        type: 'invoice_cancelled', entity_type: 'invoice', entity_id: inv.id,
        message: `Invoice ${xeroStatus === 'VOIDED' ? 'voided' : 'deleted'} in Xero, marked Cancelled`,
      }).catch(() => {});
    }
    return;
  }

  if (xeroStatus === 'AUTHORISED' || xeroStatus === 'PAID') {
    const found = await invoiceDoc.current(inv.id);
    if (found) {
      await invoiceDoc.freeze(found.inv, found.items);
      if (found.inv.status === 'draft') {
        await pool.query(`UPDATE invoices SET status='sent', updated_at=NOW() WHERE id=$1`, [inv.id]);
      }
      // Authorised in Xero is approved: a final invoice drafted with its
      // deposit unpaid voids that deposit (services/quoteAcceptance.js).
      if (found.inv.void_deposit_on_approval) {
        await require('../services/quoteAcceptance').onFinalApproved(inv.id).catch(err =>
          console.error('[xero webhook] voiding the unpaid deposit failed:', err.message));
      }
    }
  }

  for (const payment of invoice.payments || []) {
    // A payment that was later removed in Xero is still listed, marked deleted.
    if (String(payment.status || '').toUpperCase() === 'DELETED') continue;
    await applyInvoicePayment(inv.id, {
      amountCents: Math.round((payment.amount || 0) * 100),
      method: 'xero',
      reference: payment.reference || null,
      // A Date object by the time the SDK hands it over, not the string this
      // used to slice — which threw, and lost every payment made in Xero.
      paidAt: xero.xeroDate(payment.date) || undefined,
      xeroPaymentId: payment.paymentID,
    });
  }

  // Paid in Xero is paid, however it got there (a credit note, an
  // overpayment, GST rounded a cent differently from the app's total).
  if (xeroStatus === 'PAID') {
    const { rows: [now] } = await pool.query('SELECT * FROM invoices WHERE id=$1', [inv.id]);
    if (now) await settleInvoice(now);
  }
}

async function handleContactEvent(event) {
  const contact = await xero.getContact(event.resourceId);
  if (!contact) return;
  const { rows: [cust] } = await pool.query('SELECT id FROM customers WHERE xero_contact_id=$1', [contact.contactID]);
  if (!cust) return; // a contact not linked to a Dekker customer — nothing to update

  const phone = (contact.phones || []).find(p => p.phoneType === 'DEFAULT') || (contact.phones || [])[0];
  const address = (contact.addresses || [])[0];

  // Xero wins on conflict for these overlapping fields — accounting-side
  // edits are the source of truth for billing accuracy. Dekker-only fields
  // (lead_source, contact_name, etc.) are never touched here.
  await pool.query(
    `UPDATE customers SET
       name = COALESCE($1, name),
       email = COALESCE($2, email),
       phone = COALESCE($3, phone),
       address_street = COALESCE($4, address_street),
       address_city = COALESCE($5, address_city),
       address_region = COALESCE($6, address_region),
       address_postcode = COALESCE($7, address_postcode),
       updated_at = NOW()
     WHERE id=$8`,
    [contact.name || null, contact.emailAddress || null, phone?.phoneNumber || null,
     address?.addressLine1 || null, address?.city || null, address?.region || null, address?.postalCode || null,
     cust.id]
  );
}

router.post('/', async (req, res) => {
  const key = process.env.XERO_WEBHOOK_KEY;
  const rawBody = req.body; // Buffer — see express.raw() mount in index.js
  // Anything but the raw bytes (a request without a JSON content type, which
  // express.raw() leaves alone) can't be checked, and must not reach the
  // HMAC below, which throws on it.
  if (!Buffer.isBuffer(rawBody)) return res.status(401).end();

  // Financial data flows through this endpoint (invoice paid status,
  // customer contact details) — fail closed rather than soft-fail with a
  // warning like some other deferred-secret integrations in this codebase.
  if (!key) {
    console.warn('XERO_WEBHOOK_KEY is not set — rejecting Xero webhook request');
    return res.status(401).end();
  }

  const expected = Buffer.from(crypto.createHmac('sha256', key).update(rawBody).digest('base64'), 'utf8');
  const provided = Buffer.from(req.headers['x-xero-signature'] || '', 'utf8');
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    return res.status(401).end();
  }

  // Xero requires a signed 200 within 5 seconds — respond immediately, then
  // process events. The intent-to-receive validation ping has no `events`.
  res.status(200).end();

  let payload;
  try { payload = JSON.parse(rawBody.toString('utf8')); } catch { return; }
  for (const event of payload.events || []) {
    try {
      if (event.eventCategory === 'INVOICE') await handleInvoiceEvent(event);
      else if (event.eventCategory === 'CONTACT') await handleContactEvent(event);
    } catch (err) {
      console.error('Xero webhook event failed:', event, err);
    }
  }
});

module.exports = router;
// Also used by the back-up check on open invoices (services/xeroPaymentSync.js).
module.exports.handleInvoiceEvent = handleInvoiceEvent;
