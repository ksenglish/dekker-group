// Emails an invoice to its customer, with the PDF, and marks it sent. Used
// by the invoice page's Email button (controllers/invoiceController.js) and
// for a deposit invoice from an accepted quote, which adds the link to pick an
// installation date (services/quoteAcceptance.js).
const pool = require('../db/pool');
const email = require('../utils/email');
const invoiceDoc = require('./invoiceDocument');
const { logActivity } = require('../utils/activity');
const { appUrl } = require('../utils/appUrl');

const escapeHtml = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = cents => `$${(Number(cents) / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// The email as the customer gets it: { to, subject, html, booking }. Used to
// send it, and by the invoice's Preview, which shows it before it goes.
async function composeEmail(inv, theme, { intro = '', extraHtml = '' } = {}) {
  const number = invoiceDoc.invoiceNumber(inv);
  const job = invoiceDoc.jobNumber(inv);
  const owing = Math.max(0, Number(inv.total) - (Number(inv.amount_paid) || 0));
  const dueStr = inv.due_date ? new Date(inv.due_date).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const firstName = String(inv.customer_name || '').trim().split(/\s+/)[0] || 'there';
  const company = theme.companyName || 'us';
  // The online copy, where the app's address is known (utils/appUrl).
  const onlineUrl = appUrl() && inv.public_token ? `${appUrl()}/i/${inv.public_token}` : '';
  // A deposit invoice from an accepted quote carries the link to pick an
  // installation date, where that's switched on (services/quoteAcceptance.js).
  const acceptance = require('./quoteAcceptance');
  const booking = inv.is_deposit && !extraHtml ? await acceptance.bookingForEmail(inv).catch(err => {
    console.error('[invoice email] the booking link could not be added:', err.message); return null;
  }) : null;
  if (booking) extraHtml = booking.html;
  return {
    to: inv.customer_email,
    subject: `${inv.is_deposit ? 'Deposit invoice' : 'Invoice'} ${number} from ${company}${job ? ` (${job})` : ''}`,
    html: `<p>Hi ${escapeHtml(firstName)},</p>
${intro ? `<p>${intro}</p>` : ''}
<p>Please find attached ${inv.is_deposit ? 'deposit ' : ''}invoice ${escapeHtml(number)}${job ? ` for job ${escapeHtml(job)}` : ''}.</p>
<p><strong>Amount due: ${money(owing)}</strong> (incl. GST)${dueStr ? `<br>Due by ${escapeHtml(dueStr)}` : ''}</p>
${onlineUrl ? `<p><a href="${escapeHtml(onlineUrl)}">View your invoice online</a></p>` : ''}
<p>Payment details are on the invoice. Please use ${escapeHtml(number)} as the reference.</p>
${extraHtml}
<p>If you have any questions, just reply to this email.</p>
<p>Kind regards,<br>${escapeHtml(company)}</p>`,
    booking,
  };
}

class EmailError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }
async function emailInvoice(invoiceId, { userId = null, intro = '', extraHtml = '' } = {}) {
  const found = await invoiceDoc.current(invoiceId);
  if (!found) throw new EmailError('Not found', 404);
  if (!found.inv.customer_email) throw new EmailError('Customer has no email address');
  if (!found.items.length) throw new EmailError('This invoice has no line items');
  // What goes out is what the invoice keeps from here on.
  const inv = await invoiceDoc.freeze(found.inv, found.items);
  const { buffer, theme, filename } = await invoiceDoc.pdf(inv, found.items);

  const number = invoiceDoc.invoiceNumber(inv);
  const acceptance = require('./quoteAcceptance');
  const { booking, ...mail } = await composeEmail(inv, theme, { intro, extraHtml });
  await email.sendMail({
    ...mail,
    attachments: [{ filename, content: buffer, contentType: 'application/pdf' }],
  });
  await pool.query(
    `UPDATE invoices SET status = CASE WHEN status = 'paid' THEN status ELSE 'sent' END,
            delivery_status = 'sent', updated_at = NOW() WHERE id = $1`, [invoiceId]);
  if (booking) await acceptance.bookingSent(booking.quoteId, inv.customer_email);
  // Sent is approved: a final invoice drafted with its deposit unpaid voids it.
  if (inv.void_deposit_on_approval) {
    await acceptance.onFinalApproved(invoiceId).catch(err =>
      console.error('[invoice email] voiding the unpaid deposit failed:', err.message));
  }
  await logActivity({ type: 'invoice_sent', entity_type: 'invoice', entity_id: invoiceId, user_id: userId,
    message: `${inv.is_deposit ? 'Deposit invoice' : 'Invoice'} ${number} emailed to ${inv.customer_email} (${money(inv.total)})` });
  await pool.query(
    `INSERT INTO email_log (job_id, customer_id, type, recipient, status) VALUES ($1,$2,'invoice',$3,'sent')`,
    [inv.job_id, inv.customer_id, inv.customer_email]
  );
  return { number, to: inv.customer_email };
}

module.exports = { emailInvoice, composeEmail, EmailError, escapeHtml, money };
