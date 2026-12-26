// Emails an invoice to its customer, with the PDF, and marks it sent. Used
// by the invoice page's Email button (controllers/invoiceController.js) and
// for a deposit invoice from an accepted quote, which adds the link to pick an
// installation date (services/quoteAcceptance.js).
const pool = require('../db/pool');
const email = require('../utils/email');
const invoiceDoc = require('./invoiceDocument');
const { logActivity } = require('../utils/activity');
const { appUrl } = require('../utils/appUrl');
const { greetingName } = require('../utils/greeting');

const escapeHtml = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = cents => `$${(Number(cents) / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ── The email, from an editable template (Kyle, 26/12/2026) ──────────────────
// Like quotes: Email to Customer opens the email, filled from the default
// template in Settings › Email Templates (Invoice, or Deposit invoice), to read
// and change before it goes. {{online_link}} becomes a "View Invoice" button in
// what's sent. On a deposit, the link to pick an installation date goes in
// after that button, where booking is on; it isn't part of the template,
// because whether it applies is decided when the email is sent.

const CATEGORY = inv => (inv.is_deposit ? 'deposit_invoice' : 'invoice');

// Used when no template has been saved for the category.
const FALLBACK = {
  invoice: {
    subject: 'Invoice {{invoice_number}} from {{company_name}}',
    body: 'Hi {{customer_first_name}},\n\nPlease find attached invoice {{invoice_number}}.\n\nAmount due: {{amount_due}} (incl. GST), due by {{due_date}}.\n\n{{online_link}}\n\nPayment details are on the invoice. Please use {{invoice_number}} as the reference.\n\nIf you have any questions, just reply to this email.\n\nKind regards,\n{{company_name}}',
  },
  deposit_invoice: {
    subject: 'Deposit invoice {{invoice_number}} from {{company_name}}',
    body: 'Hi {{customer_first_name}},\n\nThank you for accepting our quote. Please find attached deposit invoice {{invoice_number}}.\n\nDeposit due: {{amount_due}} (incl. GST), by {{due_date}}.\n\n{{online_link}}\n\nPayment details are on the invoice. Please use {{invoice_number}} as the reference. The balance is invoiced when the job is complete, less this deposit.\n\nIf you have any questions, just reply to this email.\n\nKind regards,\n{{company_name}}',
  },
};

const resolve = (text, ctx) => String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in ctx ? ctx[k] : m));

async function senderName(userId) {
  if (!userId) return '';
  const { rows: [u] } = await pool.query('SELECT name FROM users WHERE id = $1', [userId]).catch(() => ({ rows: [] }));
  return u?.name || '';
}

function emailContext(inv, theme, sender = '') {
  const number = invoiceDoc.invoiceNumber(inv);
  const owing = Math.max(0, Number(inv.total) - (Number(inv.amount_paid) || 0));
  const due = inv.due_date ? new Date(inv.due_date).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' }) : 'on receipt';
  return {
    customer_name: inv.customer_name || '',
    customer_first_name: greetingName({ contact_name: inv.customer_contact_name, customer_name: inv.customer_name }),
    customer_company: inv.customer_company || '',
    company_name: theme.companyName || 'us',
    sender_name: sender || theme.companyName || '',
    invoice_number: number,
    invoice_total: money(inv.total),
    amount_due: money(owing),
    due_date: due,
    job_number: invoiceDoc.jobNumber(inv) || '',
    quote_number: inv.quote_number ? `QT-${String(inv.quote_number).padStart(4, '0')}` : '',
    online_link: onlineUrlOf(inv),
  };
}

const onlineUrlOf = inv => (appUrl() && inv.public_token ? `${appUrl()}/i/${inv.public_token}` : '');

async function templateFor(inv, templateId = null) {
  const category = CATEGORY(inv);
  if (templateId) {
    const { rows: [t] } = await pool.query('SELECT * FROM email_templates WHERE id = $1', [templateId]);
    if (t) return t;
  }
  const { rows: [t] } = await pool.query(
    'SELECT * FROM email_templates WHERE category = $1 ORDER BY is_default DESC, name LIMIT 1', [category]);
  return t || { id: null, ...FALLBACK[category] };
}

// The subject and plain-text body to show in the compose box.
async function draftEmail(inv, theme, { templateId = null, userId = null } = {}) {
  const t = await templateFor(inv, templateId);
  const ctx = emailContext(inv, theme, await senderName(userId));
  return { templateId: t.id, subject: resolve(t.subject, ctx), body: resolve(t.body, ctx) };
}

// The plain text as HTML: each line a paragraph, the online link a button,
// and the booking link (a deposit's) after it.
function toHtml(body, { onlineUrl, buttonLabel, colour, extraHtml }) {
  const paras = String(body || '').split('\n').map(line => `<p>${line.trim() ? escapeHtml(line) : '&nbsp;'}</p>`);
  const button = onlineUrl
    ? `<a href="${escapeHtml(onlineUrl)}" style="display:inline-block;background:${colour || '#1e40af'};color:#ffffff;padding:12px 26px;border-radius:6px;text-decoration:none;font-weight:600;font-family:Arial,Helvetica,sans-serif;">${escapeHtml(buttonLabel)}</a>`
    : '';
  const at = onlineUrl ? paras.findIndex(p => p.includes(escapeHtml(onlineUrl))) : -1;
  if (at >= 0) {
    paras[at] = paras[at].split(escapeHtml(onlineUrl)).join(button);
    if (extraHtml) paras.splice(at + 1, 0, extraHtml);
  } else if (extraHtml) {
    // No button in the text: before the sign-off, so it isn't missed.
    const signOff = paras.findIndex(p => /kind regards|regards,|thanks,|cheers/i.test(p));
    paras.splice(signOff >= 0 ? signOff : paras.length, 0, extraHtml);
  }
  return paras.join('\n');
}

// The email as the customer gets it: { to, subject, html, booking }. Used to
// send it, and by the invoice's Preview. subject/body are what was edited in
// the compose box; without them, the default template.
async function composeEmail(inv, theme, { subject = '', body = '', intro = '', extraHtml = '', userId = null } = {}) {
  if (!subject || !body) {
    const d = await draftEmail(inv, theme, { userId });
    subject = subject || d.subject;
    body = body || d.body;
  }
  if (intro) body = `${intro}\n\n${body}`;
  // A deposit invoice from an accepted quote carries the link to pick an
  // installation date, where that's switched on (services/quoteAcceptance.js).
  const acceptance = require('./quoteAcceptance');
  const booking = inv.is_deposit && !extraHtml ? await acceptance.bookingForEmail(inv).catch(err => {
    console.error('[invoice email] the booking link could not be added:', err.message); return null;
  }) : null;
  if (booking) extraHtml = booking.html;
  const html = toHtml(body, {
    onlineUrl: onlineUrlOf(inv),
    buttonLabel: inv.is_deposit ? 'View Deposit Invoice' : 'View Invoice',
    colour: theme.brandColour, extraHtml,
  });
  return { to: inv.customer_email, subject, html, booking };
}

class EmailError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }
async function emailInvoice(invoiceId, { userId = null, intro = '', extraHtml = '', subject = '', body = '' } = {}) {
  const found = await invoiceDoc.current(invoiceId);
  if (!found) throw new EmailError('Not found', 404);
  if (!found.inv.customer_email) throw new EmailError('Customer has no email address');
  if (!found.items.length) throw new EmailError('This invoice has no line items');
  // What goes out is what the invoice keeps from here on.
  const inv = await invoiceDoc.freeze(found.inv, found.items);
  const { buffer, theme, filename } = await invoiceDoc.pdf(inv, found.items);

  const number = invoiceDoc.invoiceNumber(inv);
  const acceptance = require('./quoteAcceptance');
  const { booking, ...mail } = await composeEmail(inv, theme, { intro, extraHtml, subject, body, userId });
  await email.sendMail({
    ...mail,
    attachments: [{ filename, content: buffer, contentType: 'application/pdf' }],
  });
  await pool.query(
    `UPDATE invoices SET status = CASE WHEN status = 'paid' THEN status ELSE 'sent' END,
            delivery_status = 'sent', updated_at = NOW() WHERE id = $1`, [invoiceId]);
  if (booking) await acceptance.bookingSent(booking.quoteId, inv.customer_email);
  // Sent here, so approved in Xero if it's there as a draft.
  await require('./invoiceXeroStatus').approveInXero(invoiceId).catch(() => {});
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

module.exports = { emailInvoice, composeEmail, draftEmail, EmailError, escapeHtml, money };
