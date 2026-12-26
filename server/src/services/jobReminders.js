// Day-before reminder emails to customers.
//
// The afternoon before an operations visit the customer gets a short email:
// we're coming tomorrow, at this time, to this address — reply or ring if it
// no longer suits. Sales appointments (site visits, quotes) are left out.
//
// - Off until an admin turns it on in Settings › Customer reminders.
// - Sent from 12 noon New Zealand time the day before (Kyle, 26/12/2026):
//   jobs already booked go at 12; a job booked later that day for tomorrow
//   goes straight away, even after 4pm. Checked every 5 minutes.
// - Only before the FIRST day of a job (Kyle, 26/12/2026), not every night of
//   a job that runs several days. For a return visit after a break, the
//   office sends one by hand from the job (requestReminder): it goes the
//   day before the day they pick, with the same email.
// - One per job per visit day (job_reminders), claimed before it is sent. The
//   time given is the earliest booking that day, when the first person arrives.
// - Skipped: a customer ticked "No reminder emails", a customer with no email
//   address, and a job that is complete, invoiced or cancelled.
// - Says what the visit is for, from the job: "we're starting on your new
//   fence tomorrow", "we're mowing your lawns tomorrow". Claudia writes that
//   phrase from the job's type and description (Haiku, a few words, checked
//   before use); without her, or if what comes back looks wrong, a plain
//   phrase from the job type is used instead.
const pool = require('../db/pool');
const { sendMail } = require('../utils/email');
const { OFFICE_RECORDS_EMAIL } = require('../utils/recordsEmail');
const { getStatusConfig, normaliseLabel } = require('../utils/jobStatusFlow');

const TZ = 'Pacific/Auckland';
const SETTING_KEY = 'job_reminder_emails';
const FROM_HOUR = 12;
const UNTIL_HOUR = 24;
const EVERY = 5 * 60 * 1000;
// How the email is signed: chosen in Settings, the team unless Claudia.
const SIGN_OFFS = { team: ['The Dekker Group team'], claudia: ['Claudia', 'on behalf of the Dekker Group team'] };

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
  const o = v && typeof v === 'object' ? v : {};
  return { enabled: o.enabled === true, sign_as: o.sign_as === 'claudia' ? 'claudia' : 'team' };
}

// Either or both of { enabled, sign_as }; what isn't given is kept.
async function saveSettings(change = {}) {
  const now = await getSettings();
  const next = {
    enabled: typeof change.enabled === 'boolean' ? change.enabled : now.enabled,
    sign_as: change.sign_as === 'claudia' || change.sign_as === 'team' ? change.sign_as : now.sign_as,
  };
  await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [SETTING_KEY, JSON.stringify(next)]
  );
  return getSettings();
}

async function setEnabled(enabled) {
  await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [SETTING_KEY, JSON.stringify({ ...(await getSettings()), enabled: !!enabled })]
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

// Tomorrow's operations visits that are due a reminder: the first day of a
// job, or a day the office asked for one. requestedOnly: just those asked for
// (reminders switched off in Settings still send what the office asked for).
async function findDue(visitDate, { requestedOnly = false } = {}) {
  const { rows } = await pool.query(
    `SELECT j.id, j.job_number, j.type, j.customer_id,
            j.description,
            c.name AS customer_name, c.contact_name, TRIM(c.email) AS email,
            EXISTS (SELECT 1 FROM schedules e WHERE e.job_id = j.id
                     AND e.appointment_type = 'operations' AND e.scheduled_date < $1) AS continuing,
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
        AND (EXISTS (SELECT 1 FROM job_reminder_requests q WHERE q.job_id = j.id AND q.visit_date = $1)
             OR (NOT $3::boolean AND NOT EXISTS (SELECT 1 FROM schedules e WHERE e.job_id = j.id
                   AND e.appointment_type = 'operations' AND e.scheduled_date < $1)))
      GROUP BY j.id, c.id, s.address
      ORDER BY MIN(sc.start_time) NULLS LAST`,
    [visitDate, await finishedStatusKeys(), requestedOnly]
  );
  return rows;
}

class ReminderError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

// The job's visit days from tomorrow on, and which get a reminder: for the
// job's Reminder emails box.
async function jobReminderDays(jobId, now = new Date()) {
  const tomorrow = addDays(nzDate(now), 1);
  const { rows: [job] } = await pool.query(
    `SELECT j.id, COALESCE(c.no_reminder_emails, false) AS opted_out, TRIM(c.email) AS email
       FROM jobs j LEFT JOIN customers c ON c.id = j.customer_id WHERE j.id = $1`, [jobId]);
  if (!job) throw new ReminderError('Job not found', 404);
  const { rows } = await pool.query(
    `SELECT to_char(sc.scheduled_date, 'YYYY-MM-DD') AS day, MIN(sc.start_time) AS start_time,
            (SELECT MIN(e.scheduled_date) FROM schedules e WHERE e.job_id = $1 AND e.appointment_type = 'operations') = sc.scheduled_date AS first_day,
            (SELECT r.status FROM job_reminders r WHERE r.job_id = $1 AND r.visit_date = sc.scheduled_date) AS status,
            EXISTS (SELECT 1 FROM job_reminder_requests q WHERE q.job_id = $1 AND q.visit_date = sc.scheduled_date) AS requested
       FROM schedules sc
      WHERE sc.job_id = $1 AND sc.appointment_type = 'operations' AND sc.scheduled_date >= $2
      GROUP BY sc.scheduled_date ORDER BY sc.scheduled_date LIMIT 60`, [jobId, tomorrow]);
  const settings = await getSettings();
  return {
    enabled: settings.enabled, opted_out: job.opted_out, has_email: !!job.email,
    days: rows.map(r => ({
      date: r.day, label: dayLabel(r.day), time: timeLabel(r.start_time),
      automatic: r.first_day && settings.enabled, requested: r.requested, status: r.status || null,
    })),
  };
}

// The office asks for a reminder before a chosen visit day (Kyle, 26/12/2026),
// e.g. the day they return after a break. It goes from 12 noon the day before
// that day; straight away if that is tomorrow and it's past 12.
async function requestReminder(jobId, visitDate, userId = null, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(visitDate || ''))) throw new ReminderError('Choose a day.');
  const info = await jobReminderDays(jobId, now);
  if (!info.has_email) throw new ReminderError('The customer has no email address.');
  if (info.opted_out) throw new ReminderError('This customer has "No reminder emails" ticked on their record.');
  const day = info.days.find(d => d.date === visitDate);
  if (!day) throw new ReminderError('That day isn\'t a booked visit for this job from tomorrow on.');
  if (day.status === 'sent') throw new ReminderError(`A reminder for ${day.label} has already been sent.`);
  await pool.query(
    `INSERT INTO job_reminder_requests (job_id, visit_date, requested_by) VALUES ($1, $2, $3)
     ON CONFLICT (job_id, visit_date) DO NOTHING`, [jobId, visitDate, userId]);
  let sentNow = false;
  if (visitDate === addDays(nzDate(now), 1) && nzHour(now) >= FROM_HOUR) {
    const r = await runReminders({ now, requestedOnly: true });
    sentNow = r.sent.includes(jobId);
  }
  return { ...(await jobReminderDays(jobId, now)), sent_now: sentNow };
}

// ── What the visit is for ────────────────────────────────────────────────────
//
// A phrase that reads after "we're" and before "tomorrow".

const plainText = html => String(html || '')
  .replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();

function fallbackPhrase(job) {
  const about = `${job.type || ''} ${plainText(job.description)}`.toLowerCase();
  const typeName = String(job.type || '').replace(/_/g, ' ').trim();
  const on = (first, after) => (job.continuing ? after : first);
  if (/lawn|mow/.test(about)) return 'mowing your lawns';
  if (/fenc/.test(about)) return on('starting on your new fence', 'back to carry on with your fence');
  if (/deck/.test(about)) return on('starting on your new deck', 'back to carry on with your deck');
  if (/retaining/.test(about)) return on('starting on your retaining wall', 'back to carry on with your retaining wall');
  if (/garden|landscap|plant/.test(about)) return on('starting on your garden', 'back to carry on with your garden');
  if (typeName) return on(`with you for your ${typeName} job`, `back to carry on with your ${typeName} job`);
  return on('with you', 'back with you');
}

const PHRASE_SYSTEM = `You write one short phrase for a customer reminder email from a New Zealand trades and property-services business (fencing, decks, landscaping, lawn mowing and similar). The email reads: "Just a reminder that we're <PHRASE> tomorrow". Write only <PHRASE>: 3 to 10 words, lower case, plain and professional, saying what the crew is coming to do, based on the job. If it is not the first day on this job, say they are coming back to carry on. Examples: "starting on your new fence", "back to carry on with your deck", "mowing your lawns", "installing your new gate". No times, dates, prices, names, addresses or promises. If the job doesn't make clear what the work is, answer "with you".`;

// Swappable in tests; null when there is no Claudia to ask.
let phraseWriter = async job => {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const Anthropic = require('@anthropic-ai/sdk');
  const { MODELS } = require('./claudia/worker');
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 30 * 1000, maxRetries: 1 });
  const message = await client.messages.create({
    model: MODELS.simple,
    max_tokens: 1000,
    system: PHRASE_SYSTEM,
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: { type: 'object', properties: { phrase: { type: 'string' } }, required: ['phrase'], additionalProperties: false },
      },
    },
    messages: [{
      role: 'user',
      content: `Job type: ${String(job.type || '').replace(/_/g, ' ') || 'not given'}\n`
        + `First day on this job: ${job.continuing ? 'no' : 'yes'}\n`
        + `Job description: ${plainText(job.description).slice(0, 1500) || 'none'}`,
    }],
  });
  if (message.stop_reason !== 'end_turn') return null;
  return JSON.parse(message.content.find(b => b.type === 'text')?.text || '{}').phrase || null;
};

// Customers read this, so anything unexpected falls back to the plain phrase.
function usablePhrase(p) {
  const t = String(p || '').trim().replace(/[.!]+$/, '');
  if (t.length < 4 || t.length > 70) return null;
  if (!/^[a-z][a-z0-9 ,'’&/-]*$/.test(t)) return null;
  if (/\b(tomorrow|today|am|pm|\$|free|guarantee\w*|sorry)\b/.test(t)) return null;
  return t;
}

async function visitPhrase(job) {
  try {
    const p = usablePhrase(await phraseWriter(job));
    if (p) return p;
  } catch (err) {
    console.error(`[reminders] Claudia could not word job ${job.id}:`, err.message);
  }
  return fallbackPhrase(job);
}

function reminderEmail({ job, visitDate, phone, phrase = fallbackPhrase(job), signAs = 'team' }) {
  const signOff = SIGN_OFFS[signAs] || SIGN_OFFS.team;
  const name = String(job.contact_name || job.customer_name || '').trim().split(/\s+/)[0] || 'there';
  const day = dayLabel(visitDate);
  const time = timeLabel(job.start_time);
  const when = time ? `tomorrow, ${day}, from ${time}` : `tomorrow, ${day}`;
  const where = job.address ? `, at ${job.address}` : '';
  const contact = phone
    ? `If that no longer suits, just reply to this email or call us on ${phone}.`
    : 'If that no longer suits, just reply to this email.';
  const subject = `Reminder: we're ${phrase} tomorrow${time ? ` at ${time}` : ''}`;
  const text = [
    `Hi ${name},`,
    '',
    `Just a reminder that we're ${phrase} ${when}${where}.`,
    '',
    contact,
    '',
    'Thanks,',
    ...signOff,
  ].join('\n');
  const html = `
<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937;max-width:560px">
  <p>Hi ${escapeHtml(name)},</p>
  <p>Just a reminder that we're ${escapeHtml(phrase)}
     <strong>${escapeHtml(when)}</strong>${escapeHtml(where)}.</p>
  <p>${escapeHtml(contact)}</p>
  <p>Thanks,<br>${signOff.map(escapeHtml).join('<br>')}</p>
</div>`;
  return { subject, html, text };
}

// One pass. `force` skips the on/off setting and the time window (tests only).
// Switched off in Settings, only reminders the office asked for go.
async function runReminders({ now = new Date(), force = false, requestedOnly = false } = {}) {
  const result = { sent: [], failed: [], skipped: null, visitDate: null };
  const settings = await getSettings();
  if (!force) {
    const h = nzHour(now);
    if (h < FROM_HOUR || h >= UNTIL_HOUR) { result.skipped = 'before 12 noon'; return result; }
    if (!settings.enabled) requestedOnly = true;
  }
  const visitDate = addDays(nzDate(now), 1);
  result.visitDate = visitDate;
  const due = await findDue(visitDate, { requestedOnly });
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
      const phrase = await visitPhrase(job);
      await sendMail({ to: job.email, replyTo: OFFICE_RECORDS_EMAIL, ...reminderEmail({ job, visitDate, phone, phrase, signAs: settings.sign_as }) });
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
  runReminders, startJobReminders, findDue, reminderEmail, getSettings, setEnabled, saveSettings, timeLabel, dayLabel,
  jobReminderDays, requestReminder, ReminderError,
  fallbackPhrase, usablePhrase, visitPhrase,
  _setPhraseWriter: fn => { phraseWriter = fn; },
};
