// Day-before reminder emails to customers.
//
// The afternoon before an operations visit the customer gets a short email:
// we're coming tomorrow, at this time, to this address — reply or ring if it
// no longer suits. Sales appointments (site visits, quotes) are left out.
//
// - Off until an admin turns it on in Settings › Customer reminders.
// - Sent between 3pm and 8pm New Zealand time; checked every 15 minutes, so a
//   booking made at 4pm for tomorrow still gets one.
// - One per job per visit day (job_reminders), claimed before it is sent. The
//   time given is the earliest booking that day, when the first person arrives.
// - Skipped: a customer ticked "No reminder emails", a customer with no email
//   address, and a job that is complete, invoiced or cancelled.
const pool = require('../db/pool');
const { sendMail } = require('../utils/email');
const { OFFICE_RECORDS_EMAIL } = require('../utils/recordsEmail');
const { getStatusConfig, normaliseLabel } = require('../utils/jobStatusFlow');

const TZ = 'Pacific/Auckland';
const SETTING_KEY = 'job_reminder_emails';
const FROM_HOUR = 15;
const UNTIL_HOUR = 20;
const EVERY = 15 * 60 * 1000;
const SIGN_OFF = 'The Dekker Group team';

const escapeHtml = s => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const nzDate = (at = new Date()) => at.toLocaleDateString('en-CA', { timeZone: TZ });
const nzHour = (at = new Date()) =>
  Number(at.toLocaleString('en-US', { timeZone: TZ, hour: '2-digit', hour12: false })) % 24;

function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// "Wednesday 23 December"
const dayLabel = ymd => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-NZ', {
  weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC',
});

// "09:30:00" → "9:30am", "13:00:00" → "1:00pm"
function timeLabel(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  if (!m) return null;
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]}${h < 12 ? 'am' : 'pm'}`;
}

async function getSettings() {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key = $1', [SETTING_KEY]);
  const v = rows[0]?.value;
  return { enabled: !!(v && typeof v === 'object' && v.enabled === true) };
}

async function setEnabled(enabled) {
  await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [SETTING_KEY, JSON.stringify({ enabled: !!enabled })]
  );
  return getSettings();
}

// Finished work gets no reminder. Statuses are admin-editable, so by label.
async function finishedStatusKeys() {
  const config = await getStatusConfig();
  const keys = new Set(['complete', 'cancelled', 'invoiced']);
  for (const s of config) {
    if (/complete|cancel|invoic|paid|lost|declined/.test(normaliseLabel(s.label))) keys.add(s.key);
  }
  return [...keys];
}

async function officePhone() {
  try {
    const { rows } = await pool.query(`SELECT value FROM settings WHERE key = 'office_contact'`);
    return String(rows[0]?.value?.phone || '').trim();
  } catch { return ''; }
}

// Tomorrow's operations visits that are due a reminder.
async function findDue(visitDate) {
  const { rows } = await pool.query(
    `SELECT j.id, j.job_number, j.type, j.customer_id,
            c.name AS customer_name, c.contact_name, TRIM(c.email) AS email,
            COALESCE(s.address, j.site_address) AS address,
            MIN(sc.start_time) AS start_time
       FROM schedules sc
       JOIN jobs j ON j.id = sc.job_id
       JOIN customers c ON c.id = j.customer_id
       LEFT JOIN customer_sites s ON s.id = j.site_id
      WHERE sc.scheduled_date = $1
        AND sc.appointment_type = 'operations'
        AND NOT (j.status = ANY($2::text[]))
        AND COALESCE(c.no_reminder_emails, false) = false
        AND COALESCE(TRIM(c.email), '') <> ''
        AND NOT EXISTS (SELECT 1 FROM job_reminders r WHERE r.job_id = j.id AND r.visit_date = $1)
      GROUP BY j.id, c.id, s.address
      ORDER BY MIN(sc.start_time) NULLS LAST`,
    [visitDate, await finishedStatusKeys()]
  );
  return rows;
}

function reminderEmail({ job, visitDate, phone }) {
  const name = String(job.contact_name || job.customer_name || '').trim().split(/\s+/)[0] || 'there';
  const day = dayLabel(visitDate);
  const time = timeLabel(job.start_time);
  const when = time ? `tomorrow, ${day}, starting at ${time}` : `tomorrow, ${day}`;
  const where = job.address ? ` at ${job.address}` : '';
  const contact = phone
    ? `If that no longer suits, just reply to this email or call us on ${phone}.`
    : 'If that no longer suits, just reply to this email.';
  const subject = `Reminder: we're with you tomorrow${time ? ` at ${time}` : ''}`;
  const text = [
    `Hi ${name},`,
    '',
    `Just a reminder that the Dekker Group team is booked to be with you ${when}${where}.`,
    '',
    contact,
    '',
    'Thanks,',
    SIGN_OFF,
  ].join('\n');
  const html = `
<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937;max-width:560px">
  <p>Hi ${escapeHtml(name)},</p>
  <p>Just a reminder that the Dekker Group team is booked to be with you
     <strong>${escapeHtml(when)}</strong>${escapeHtml(where)}.</p>
  <p>${escapeHtml(contact)}</p>
  <p>Thanks,<br>${escapeHtml(SIGN_OFF)}</p>
</div>`;
  return { subject, html, text };
}

// One pass. `force` skips the on/off setting and the time window (tests only).
async function runReminders({ now = new Date(), force = false } = {}) {
  const result = { sent: [], failed: [], skipped: null, visitDate: null };
  if (!force) {
    if (!(await getSettings()).enabled) { result.skipped = 'turned off'; return result; }
    const h = nzHour(now);
    if (h < FROM_HOUR || h >= UNTIL_HOUR) { result.skipped = 'outside 3pm–8pm'; return result; }
  }
  const visitDate = addDays(nzDate(now), 1);
  result.visitDate = visitDate;
  const due = await findDue(visitDate);
  if (!due.length) return result;
  const phone = await officePhone();

  for (const job of due) {
    // Claim first: whoever inserts the row sends the email.
    const { rowCount } = await pool.query(
      `INSERT INTO job_reminders (job_id, visit_date, recipient, start_time)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [job.id, visitDate, job.email, job.start_time]
    );
    if (!rowCount) continue;
    try {
      await sendMail({ to: job.email, replyTo: OFFICE_RECORDS_EMAIL, ...reminderEmail({ job, visitDate, phone }) });
      await pool.query(`UPDATE job_reminders SET status = 'sent', sent_at = NOW() WHERE job_id = $1 AND visit_date = $2`, [job.id, visitDate]);
      await pool.query(
        `INSERT INTO email_log (job_id, customer_id, type, recipient, status) VALUES ($1, $2, 'reminder', $3, 'sent')`,
        [job.id, job.customer_id, job.email]
      ).catch(() => {});
      result.sent.push(job.id);
    } catch (err) {
      // Left as failed, not retried: a second email an hour later is worse
      // than none, and the office can see it on the customer's email history.
      console.error(`[reminders] email for job ${job.id} failed:`, err.message);
      await pool.query(`UPDATE job_reminders SET status = 'failed' WHERE job_id = $1 AND visit_date = $2`, [job.id, visitDate]).catch(() => {});
      await pool.query(
        `INSERT INTO email_log (job_id, customer_id, type, recipient, status) VALUES ($1, $2, 'reminder', $3, 'failed')`,
        [job.id, job.customer_id, job.email]
      ).catch(() => {});
      result.failed.push(job.id);
    }
  }
  if (result.sent.length || result.failed.length) {
    console.log(`[reminders] ${visitDate}: ${result.sent.length} sent${result.failed.length ? `, ${result.failed.length} failed` : ''}`);
  }
  return result;
}

function startJobReminders() {
  const run = () => runReminders().catch(err => console.error('[reminders] run failed:', err.message));
  setTimeout(run, 2 * 60 * 1000).unref();
  setInterval(run, EVERY).unref();
}

module.exports = {
  runReminders, startJobReminders, findDue, reminderEmail, getSettings, setEnabled, timeLabel, dayLabel,
};
