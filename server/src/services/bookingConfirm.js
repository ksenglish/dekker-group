// A date the customer pencils in online, and the office confirming it
// (Kyle, 26/12/2026).
//
// 1. When the customer picks a date (services/quoteAcceptance.js book):
//    - the customer gets an email: the date is pencilled in, and the team will
//      be in touch closer to the time to confirm the start date and time;
//    - the office and the job's salesperson (whoever raised the quote) are
//      told it was booked online.
// 2. Three working days before that date, if it still isn't confirmed, the
//    office is emailed: the customer is pencilled in, confirmation required.
// 3. On the job's summary panel the office confirms it: ticks "Called", or
//    emails the customer the booking confirmation (its own template in
//    Settings › Email Templates, with the start date and time). Either turns
//    the panel's "Scheduled date confirmed" item green.
//
// The confirmation is a confirmation, not the day-before reminder, which
// still goes as usual (services/jobReminders.js).
const pool = require('../db/pool');
const { sendMail } = require('../utils/email');
const { OFFICE_RECORDS_EMAIL } = require('../utils/recordsEmail');
const { logActivity } = require('../utils/activity');
const { greetingName } = require('../utils/greeting');
const { getThemeById } = require('../utils/documentThemes');
const qa = require('./quoteAcceptance');

const NOTICE_WORKING_DAYS = 3;
const EVERY = 60 * 60 * 1000;

class ConfirmError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const paragraphs = text => String(text || '').split('\n').map(l => `<p>${l.trim() ? esc(l) : '&nbsp;'}</p>`).join('\n');
const jobNo = q => (q.job_number ? `JB${String(q.job_number).padStart(5, '0')}` : '');

// "08:00" → "8:00am"
function timeLabel(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  if (!m) return '';
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]}${h < 12 ? 'am' : 'pm'}`;
}

async function companyName(q) {
  try { return (await getThemeById(q.theme_id)).companyName || 'the Dekker Group team'; }
  catch { return 'the Dekker Group team'; }
}

async function salesEmail(userId) {
  if (!userId) return null;
  const { rows: [u] } = await pool.query('SELECT email FROM users WHERE id = $1 AND is_active', [userId]).catch(() => ({ rows: [] }));
  return u?.email || null;
}

// The working days from today until `date` (0 when it's today).
async function workingDaysUntil(date, shut) {
  let n = 0;
  for (let d = qa.todayNz(), guard = 0; d < date && guard < 400; guard++) {
    d = qa.addDays(d, 1);
    if (qa.isWorkingDay(d, shut)) n++;
  }
  return n;
}

// ── 1. Booked online ─────────────────────────────────────────────────────────

async function onBooked(q, date, days, crew = []) {
  const label = qa.niceDate(date);
  const company = await companyName(q);
  const name = greetingName({ contact_name: q.customer_contact_name, customer_name: q.customer_name });
  const length = days > 1 ? ` The job is expected to take about ${days} working days.` : '';
  if (q.customer_email) {
    await sendMail({
      to: q.customer_email,
      replyTo: OFFICE_RECORDS_EMAIL,
      subject: `Your installation date is pencilled in: ${label}`,
      html: `<p>Hi ${esc(name)},</p>
<p>Thanks for choosing your date. We've pencilled you in for <strong>${esc(label)}</strong>.${esc(length)}</p>
<p>The team will be in touch closer to the time to confirm the start date and time.</p>
<p>If you have any questions, just reply to this email.</p>
<p>Kind regards,<br>${esc(company)}</p>`,
    }).then(() => pool.query(
      `INSERT INTO email_log (job_id, customer_id, type, recipient, status) VALUES ($1, $2, 'booking', $3, 'sent')`,
      [q.job_id, q.customer_id, q.customer_email]).catch(() => {}))
      .catch(err => console.error('[booking] customer email failed:', err.message));
  }
  const to = [...new Set([OFFICE_RECORDS_EMAIL, await salesEmail(q.created_by)].filter(Boolean).map(e => e.toLowerCase()))];
  const link = require('../utils/appUrl').appUrl();
  await sendMail({
    to: to.join(', '),
    subject: `Booked online: ${q.customer_name || 'a customer'} pencilled in for ${label}${jobNo(q) ? ` (${jobNo(q)})` : ''}`,
    html: `<p><strong>${esc(q.customer_name || 'The customer')}</strong> picked their installation date online for quote ${esc(qa.quoteNo(q))}${jobNo(q) ? ` (job ${esc(jobNo(q))})` : ''}.</p>
<p>Pencilled in: <strong>${esc(label)}</strong>, ${days} working day${days === 1 ? '' : 's'}${crew.length ? `, with ${esc(crew.join(', '))}` : ''}. The bookings are in the Schedule and the job is now Scheduled.</p>
<p>It still needs confirming with the customer: on the job's summary panel, tick Called or send the booking confirmation. You'll get a reminder ${NOTICE_WORKING_DAYS} working days before if it hasn't been.</p>
${link && q.job_id ? `<p><a href="${esc(`${link}/jobs/${q.job_id}`)}">Open the job</a></p>` : ''}`,
  }).catch(err => console.error('[booking] office email failed:', err.message));
}

// ── 2. Three working days out, still not confirmed ───────────────────────────

async function runNotices() {
  const shut = await qa.closures();
  const { rows } = await pool.query(
    `SELECT q.id FROM quotes q
      WHERE q.booked_date IS NOT NULL AND q.booked_date >= CURRENT_DATE
        AND q.booking_confirmed_at IS NULL AND q.booking_confirm_notified_at IS NULL`);
  const sent = [];
  for (const { id } of rows) {
    const q = await qa.loadQuote('q.id', id);
    if (!q?.booked_date || (await workingDaysUntil(q.booked_date, shut)) > NOTICE_WORKING_DAYS) continue;
    // Claimed first, so two servers don't both send it.
    const { rowCount } = await pool.query(
      `UPDATE quotes SET booking_confirm_notified_at = NOW() WHERE id = $1 AND booking_confirm_notified_at IS NULL`, [id]);
    if (!rowCount) continue;
    const label = qa.niceDate(q.booked_date);
    const link = require('../utils/appUrl').appUrl();
    try {
      await sendMail({
        to: OFFICE_RECORDS_EMAIL,
        subject: `Confirmation required: ${q.customer_name || 'customer'} pencilled in for ${label}${jobNo(q) ? ` (${jobNo(q)})` : ''}`,
        html: `<p>The customer for quote ${esc(qa.quoteNo(q))}${jobNo(q) ? ` (job ${esc(jobNo(q))})` : ''}, <strong>${esc(q.customer_name || '')}</strong>, is automatically pencilled in on the date they requested: <strong>${esc(label)}</strong>.</p>
<p>Confirmation required. On the job's summary panel, tick Called once you've rung them, or send the booking confirmation email with the start date and time.</p>
${link && q.job_id ? `<p><a href="${esc(`${link}/jobs/${q.job_id}`)}">Open the job</a></p>` : ''}`,
      });
      await logActivity({ type: 'booking_confirm_due', entity_type: 'quote', entity_id: q.id,
        message: `Office reminded to confirm ${q.customer_name || 'the customer'}'s pencilled-in date, ${label}` }).catch(() => {});
      sent.push(id);
    } catch (err) {
      console.error('[booking] confirmation notice failed:', err.message);
      await pool.query('UPDATE quotes SET booking_confirm_notified_at = NULL WHERE id = $1', [id]).catch(() => {});
    }
  }
  return { sent };
}

function startBookingNotices() {
  const run = () => runNotices().catch(err => console.error('[booking] notices failed:', err.message));
  setTimeout(run, 3 * 60 * 1000).unref();
  setInterval(run, EVERY).unref();
}

// ── 3. On the job: the item, Called, and the confirmation email ──────────────

async function bookedQuote(jobId) {
  const { rows: [row] } = await pool.query(
    `SELECT id FROM quotes WHERE job_id = $1 AND booked_date IS NOT NULL ORDER BY booked_at DESC NULLS LAST LIMIT 1`, [jobId]);
  return row ? qa.loadQuote('q.id', row.id) : null;
}

async function confirmState(q) {
  const { rows: [c] } = await pool.query(
    `SELECT q.booking_confirmed_at, q.booking_confirm_method, q.booking_confirm_notified_at,
            to_char(q.booking_start_date, 'YYYY-MM-DD') AS start_date, to_char(q.booking_start_time, 'HH24:MI') AS start_time,
            u.name AS confirmed_by
       FROM quotes q LEFT JOIN users u ON u.id = q.booking_confirmed_by WHERE q.id = $1`, [q.id]);
  return c;
}

// For the job's summary panel. null: nothing was booked online.
async function jobStatus(jobId) {
  const q = await bookedQuote(jobId);
  if (!q) return null;
  const c = await confirmState(q);
  return {
    quote_id: q.id, quote_number: qa.quoteNo(q),
    booked_date: q.booked_date, booked_label: qa.niceDate(q.booked_date),
    confirmed: !!c.booking_confirmed_at, confirmed_at: c.booking_confirmed_at, method: c.booking_confirm_method,
    confirmed_by: c.confirmed_by, start_date: c.start_date, start_time: c.start_time,
    start_label: c.start_date ? qa.niceDate(c.start_date) : null, start_time_label: timeLabel(c.start_time),
    office_notified: !!c.booking_confirm_notified_at, has_email: !!q.customer_email,
  };
}

async function markCalled(jobId, userId) {
  const q = await bookedQuote(jobId);
  if (!q) throw new ConfirmError('Nothing on this job was booked online.', 404);
  await pool.query(
    `UPDATE quotes SET booking_confirmed_at = NOW(), booking_confirmed_by = $2, booking_confirm_method = 'called' WHERE id = $1`,
    [q.id, userId]);
  await logActivity({ type: 'booking_confirmed', entity_type: 'quote', entity_id: q.id, user_id: userId,
    message: `Pencilled-in date ${qa.niceDate(q.booked_date)} confirmed with the customer by phone` }).catch(() => {});
  return jobStatus(jobId);
}

const FALLBACK = {
  subject: 'Your start date is confirmed: {{start_date}}',
  body: 'Hi {{customer_first_name}},\n\nThanks for booking in with us. We are confirming your start date and time:\n\nStart: {{start_date}} at {{start_time}}\n\nWe will see you then. If anything changes, just reply to this email or give us a call.\n\nKind regards,\n{{sender_name}}\n{{company_name}}',
};
const resolve = (text, ctx) => String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in ctx ? ctx[k] : m));
const okDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const okTime = t => /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(t || ''));

async function context(q, { start_date, start_time }, userId) {
  const { rows: [u] } = userId ? await pool.query('SELECT name FROM users WHERE id = $1', [userId]) : { rows: [] };
  const company = await companyName(q);
  const days = q.job_id ? (await pool.query(
    `SELECT COUNT(DISTINCT scheduled_date)::int n FROM schedules WHERE job_id = $1 AND appointment_type = 'operations' AND scheduled_date >= $2`,
    [q.job_id, q.booked_date])).rows[0].n : 0;
  return {
    customer_first_name: greetingName({ contact_name: q.customer_contact_name, customer_name: q.customer_name }),
    customer_name: q.customer_name || '',
    company_name: company,
    sender_name: u?.name || company,
    job_number: jobNo(q),
    quote_number: qa.quoteNo(q),
    site_address: q.job_site_address || '',
    booked_date: qa.niceDate(q.booked_date),
    start_date: qa.niceDate(start_date),
    start_time: timeLabel(start_time),
    days: String(days || ''),
  };
}

async function confirmationDraft(jobId, { start_date, start_time, templateId } = {}, userId = null) {
  const q = await bookedQuote(jobId);
  if (!q) throw new ConfirmError('Nothing on this job was booked online.', 404);
  const c = await confirmState(q);
  start_date = okDate(start_date) ? start_date : (c.start_date || q.booked_date);
  start_time = okTime(start_time) ? start_time : (c.start_time || '08:00');
  let t = null;
  if (templateId) t = (await pool.query('SELECT * FROM email_templates WHERE id = $1', [templateId])).rows[0];
  if (!t) t = (await pool.query(`SELECT * FROM email_templates WHERE category = 'booking_confirmation' ORDER BY is_default DESC, name LIMIT 1`)).rows[0];
  t = t || { id: null, ...FALLBACK };
  const ctx = await context(q, { start_date, start_time }, userId);
  return { templateId: t.id, subject: resolve(t.subject, ctx), body: resolve(t.body, ctx), start_date, start_time, to: q.customer_email || null };
}

async function sendConfirmation(jobId, { subject, body, start_date, start_time } = {}, userId = null) {
  const q = await bookedQuote(jobId);
  if (!q) throw new ConfirmError('Nothing on this job was booked online.', 404);
  if (!q.customer_email) throw new ConfirmError('The customer has no email address. Ring them and tick Called instead.');
  if (!okDate(start_date)) throw new ConfirmError('Choose the start date.');
  if (!okTime(start_time)) throw new ConfirmError('Choose the start time.');
  if (!String(subject || '').trim() || !String(body || '').trim()) {
    const d = await confirmationDraft(jobId, { start_date, start_time }, userId);
    subject = String(subject || '').trim() || d.subject;
    body = String(body || '').trim() ? body : d.body;
  }
  await sendMail({ to: q.customer_email, replyTo: OFFICE_RECORDS_EMAIL, subject: String(subject).slice(0, 500), html: paragraphs(String(body).slice(0, 20000)) });
  await pool.query(
    `UPDATE quotes SET booking_confirmed_at = NOW(), booking_confirmed_by = $2, booking_confirm_method = 'emailed',
            booking_start_date = $3, booking_start_time = $4 WHERE id = $1`,
    [q.id, userId, start_date, start_time]);
  await pool.query(
    `INSERT INTO email_log (job_id, customer_id, type, recipient, status) VALUES ($1, $2, 'booking_confirmation', $3, 'sent')`,
    [q.job_id, q.customer_id, q.customer_email]).catch(() => {});
  await logActivity({ type: 'booking_confirmed', entity_type: 'quote', entity_id: q.id, user_id: userId,
    message: `Booking confirmation emailed to ${q.customer_email}: start ${qa.niceDate(start_date)} at ${timeLabel(start_time)}` }).catch(() => {});
  return jobStatus(jobId);
}

module.exports = {
  onBooked, runNotices, startBookingNotices, jobStatus, markCalled, confirmationDraft, sendConfirmation,
  workingDaysUntil, ConfirmError, NOTICE_WORKING_DAYS,
};
