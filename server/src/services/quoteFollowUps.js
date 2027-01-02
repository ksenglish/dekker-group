// Quote follow-up (Kyle, 28/12/2026).
//
// 1. The salesperson is told, once, when the customer first opens their quote:
//    the moment to ring them is while it is in front of them.
// 2. A quote sent and not accepted after 3 days, and again after 7 (Settings ›
//    Automations), gets a short, friendly nudge drafted for the office.
//    Claudia writes it (Haiku, checked before use); without her a plain
//    wording is used. It is a DRAFT: nothing goes to the customer until
//    somebody in the office reads it, changes what they like and presses
//    Send on the Follow-ups page. A to-do points them at it.
//
// 3. Automatic reminders (Kyle, 2/1/2027): for quotes sent after they were
//    added (quotes.auto_reminders), a plain reminder with the quote's online
//    link goes to the customer by itself at the same days, on weekdays in
//    working hours, until the quote is accepted or declined. Switch in
//    Settings › Automations, on to start. Those quotes get no office draft.
//
// Old quotes are left alone: a stage is drafted only inside its own window
// (3 to 6 days for the first, 7 to 21 for the second), so switching this on
// does not draft a nudge for every quote ever sent.
const pool = require('../db/pool');
const { sendMail } = require('../utils/email');
const { appUrl } = require('../utils/appUrl');
const { logActivity } = require('../utils/activity');
const { OFFICE_RECORDS_EMAIL } = require('../utils/recordsEmail');
const auto = require('./automations');

const WINDOW_END = 21;
const quoteNo = q => (q.quote_number ? `QT-${String(q.quote_number).padStart(4, '0')}` : 'your quote');
const quoteLink = q => (appUrl() && q.public_token ? `${appUrl()}/q/${q.public_token}` : '');

async function loadQuote(quoteId) {
  const { rows: [q] } = await pool.query(
    `SELECT q.*, c.name AS customer_name, c.contact_name, c.email AS customer_email,
            j.type AS job_type, j.description AS job_description, j.job_number,
            u.name AS rep_name, u.email AS rep_email
       FROM quotes q
       LEFT JOIN customers c ON c.id = q.customer_id
       LEFT JOIN jobs j ON j.id = q.job_id
       LEFT JOIN users u ON u.id = q.created_by
      WHERE q.id = $1`, [quoteId]);
  return q || null;
}

// The customer's own address: the one the quote was emailed to, else the
// customer's.
async function customerEmailFor(q) {
  const { rows: [r] } = await pool.query(
    `SELECT email FROM quote_email_recipients
      WHERE quote_id = $1 AND role = 'customer'
      ORDER BY sent_at NULLS LAST LIMIT 1`, [q.id]).catch(() => ({ rows: [] }));
  return r?.email || q.customer_email || null;
}

// ── 1. Opened ───────────────────────────────────────────────────────────────

// Called from the public quote page when anyone but the sender opens it.
async function onCustomerView(quoteId, who = 'the customer') {
  const s = await auto.getSettings();
  if (!s.quote_view_alert) return { skipped: 'off' };
  // Claimed first, so two views at once send one email.
  const { rows: [claimed] } = await pool.query(
    `UPDATE quotes SET view_notified_at = NOW()
      WHERE id = $1 AND view_notified_at IS NULL AND sent_at IS NOT NULL
        AND accepted_at IS NULL AND declined_at IS NULL
      RETURNING id`, [quoteId]);
  if (!claimed) return { skipped: 'already' };
  const q = await loadQuote(quoteId);
  let to = q.rep_email;
  if (!to) {
    const { rows: [r] } = await pool.query(
      `SELECT email FROM quote_email_recipients WHERE quote_id = $1 AND role = 'sender' LIMIT 1`, [quoteId])
      .catch(() => ({ rows: [] }));
    to = r?.email || OFFICE_RECORDS_EMAIL;
  }
  const label = quoteNo(q);
  const link = appUrl() && q.job_id ? `${appUrl()}/jobs/${q.job_id}` : '';
  const total = auto.money(q.total);
  const subject = `${q.customer_name || 'Your customer'} has just opened ${label}`;
  const html = auto.wrap(
    `<p style="margin:0 0 14px;">Hi ${auto.escapeHtml(auto.firstName(q.rep_name))},</p>`
    + `<p style="margin:0 0 14px;"><strong>${auto.escapeHtml(q.customer_name || 'The customer')}</strong> has just opened `
    + `<strong>${auto.escapeHtml(label)}</strong> (${auto.escapeHtml(total)} incl. GST)`
    + `${who && who !== 'customer' ? `, from ${auto.escapeHtml(who)}` : ''}. `
    + 'It\'s in front of them now, so it\'s a good time to give them a call.</p>'
    + (link ? auto.button(link, 'Open the job') : ''));
  const text = `${q.customer_name || 'The customer'} has just opened ${label} (${total} incl. GST). `
    + `It's in front of them now, so it's a good time to give them a call.${link ? `\n\n${link}` : ''}`;
  try {
    await sendMail({ to, subject, html, text });
    await logActivity({ type: 'quote_view_alert', entity_type: 'quote', entity_id: quoteId, message: `Told ${to} the customer opened it` });
    return { sent: to };
  } catch (err) {
    console.error('[follow-ups] quote opened alert failed:', err.message);
    return { failed: err.message };
  }
}

// ── 2. The nudges ───────────────────────────────────────────────────────────

const NUDGE_SYSTEM = `You write short follow-up emails for Dekker Group, a New Zealand trades business (heat pumps, ventilation, electrical, decking and fencing). A customer was sent a quote a few days ago and hasn't replied. Write a friendly, low-pressure nudge from the office: check they received it, offer to answer questions or adjust anything, and say they can accept online with the link. New Zealand English, plain and warm, no hard sell, no discounts, no deadlines, no exclamation marks, nothing invented about the job. 60 to 110 words in the body. Do not include a greeting line, a sign-off, a link or the price; those are added for you.`;

// Swappable in tests.
let nudgeWriter = async ({ q, days, first }) => {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const Anthropic = require('@anthropic-ai/sdk');
  const { MODELS } = require('./claudia/worker');
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 30 * 1000, maxRetries: 1 });
  const message = await client.messages.create({
    model: MODELS.simple,
    max_tokens: 1200,
    system: NUDGE_SYSTEM,
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: { subject: { type: 'string' }, body: { type: 'string' } },
          required: ['subject', 'body'], additionalProperties: false,
        },
      },
    },
    messages: [{
      role: 'user',
      content: `Quote: ${quoteNo(q)}\nWhat it's for: ${String(q.job_type || '').replace(/_/g, ' ') || 'not given'}`
        + `\nJob description: ${String(q.job_description || '').replace(/<[^>]+>/g, ' ').slice(0, 800) || 'none'}`
        + `\nDays since it was sent: ${days}\nThis is the ${first ? 'first' : 'second'} follow-up.`,
    }],
  });
  if (message.stop_reason !== 'end_turn') return null;
  return JSON.parse(message.content.find(b => b.type === 'text')?.text || '{}');
};
function setNudgeWriter(fn) { nudgeWriter = fn; }

// What Claudia wrote, if it is fit to put in front of the office.
function usableNudge(n) {
  const subject = String(n?.subject || '').trim();
  const body = String(n?.body || '').trim();
  const words = body.split(/\s+/).length;
  if (subject.length < 4 || subject.length > 90 || words < 25 || words > 180) return null;
  if (/https?:|www\.|\$|\b(discount|% off|expires?|last chance|urgent)\b/i.test(subject + body)) return null;
  if (/^(hi|hello|dear|kia ora)\b/i.test(body) || /<[a-z]/i.test(body)) return null;
  return { subject, body };
}

function templateNudge(q, first) {
  const label = quoteNo(q);
  return first
    ? {
      subject: `Following up on ${label}`,
      body: `I just wanted to check that ${label} came through all right, and whether you had any questions about it. `
        + 'If anything needs changing, whether it\'s the scope, the timing or the options, let us know and we can adjust it.\n\n'
        + 'When you\'re ready, you can accept it online with the link below, or simply reply to this email.',
    }
    : {
      subject: `Any questions about ${label}?`,
      body: `I'm following up on ${label} that we sent through last week. No pressure at all; we just want to make sure `
        + 'you have everything you need to decide. If it would help to talk it through or look at a different option, '
        + 'reply to this email or give us a call.\n\nThe link below has the full quote, and you can accept it there too.',
    };
}

// The email as the customer will get it.
function nudgeEmail(q, { body }) {
  const link = quoteLink(q);
  const name = auto.firstName(q.contact_name || q.customer_name);
  const html = auto.wrap(
    `<p style="margin:0 0 14px;">Hi ${auto.escapeHtml(name)},</p>${auto.paragraphs(body)}`
    + (link ? auto.button(link, 'View your quote') : '')
    + '<p style="margin:0;">Thanks,<br>The Dekker Group team</p>');
  const text = `Hi ${name},\n\n${body}\n\n${link ? `View your quote: ${link}\n\n` : ''}Thanks,\nThe Dekker Group team`;
  return { html, text };
}

// Quotes sent, still open, inside a stage's window, with no draft for it yet.
// auto: true for quotes on automatic reminders, false for the rest, null
// for every quote.
async function dueNudges(days, now = new Date(), auto = null) {
  const stages = [...days].sort((a, b) => a - b);
  const { rows } = await pool.query(
    `SELECT q.id, q.quote_number, q.public_token, q.job_id, q.sent_at,
            FLOOR(EXTRACT(EPOCH FROM ($1::timestamptz - q.sent_at)) / 86400)::int AS age,
            ARRAY(SELECT f.stage FROM quote_followups f WHERE f.quote_id = q.id) AS done
       FROM quotes q
      WHERE q.sent_at IS NOT NULL AND q.accepted_at IS NULL AND q.declined_at IS NULL
        AND q.claudia_request_id IS NULL
        AND COALESCE(q.status, '') NOT IN ('accepted', 'declined', 'draft', 'cancelled', 'expired')
        AND (q.expires_at IS NULL OR q.expires_at >= ($1::timestamptz)::date)
        AND q.sent_at <= $1::timestamptz - make_interval(days => $2)
        AND q.sent_at >= $1::timestamptz - make_interval(days => $3)
        AND ($4::boolean IS NULL OR COALESCE(q.auto_reminders, FALSE) = $4::boolean)`,
    [now.toISOString(), stages[0], WINDOW_END, auto]);
  const out = [];
  for (const r of rows) {
    // The latest stage it has reached, if that stage's window is still open.
    const reached = stages.filter(d => r.age >= d);
    const stage = reached[reached.length - 1];
    const next = stages[stages.indexOf(stage) + 1];
    if (stage == null || r.done.includes(stage)) continue;
    if (next != null && r.age >= next) continue;
    out.push({ ...r, stage });
  }
  return out;
}

async function draftNudge(quoteId, stage, firstStage) {
  const q = await loadQuote(quoteId);
  if (!q) return null;
  let words = null;
  let by = 'template';
  try {
    words = usableNudge(await nudgeWriter({ q, days: stage, first: stage === firstStage }));
    if (words) by = 'claudia';
  } catch (err) {
    console.error(`[follow-ups] Claudia could not word the nudge for ${quoteNo(q)}:`, err.message);
  }
  if (!words) words = templateNudge(q, stage === firstStage);
  const to = await customerEmailFor(q);
  const { rows: [f] } = await pool.query(
    `INSERT INTO quote_followups (quote_id, stage, to_email, subject, body, written_by)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (quote_id, stage) DO NOTHING RETURNING *`,
    [q.id, stage, to, words.subject, words.body, by]);
  if (!f) return null;
  const todoId = await auto.raiseTodo({
    description: `Send the follow-up for ${quoteNo(q)}${q.customer_name ? ` — ${q.customer_name}` : ''}`,
    notes: `Sent ${stage} days ago and not accepted yet. ${by === 'claudia' ? 'Claudia' : 'The app'} has drafted a `
      + 'friendly nudge: read it, change what you like and send it from Follow-ups › Quote nudges.',
    jobId: q.job_id,
  });
  if (todoId) await pool.query('UPDATE quote_followups SET todo_id = $2 WHERE id = $1', [f.id, todoId]);
  return { ...f, todo_id: todoId };
}

async function runQuoteNudges({ now = new Date() } = {}) {
  const s = await auto.getSettings();
  if (!s.quote_nudge_drafts) return [];
  const made = [];
  // Quotes on automatic reminders get those instead, while they're on.
  for (const d of await dueNudges(s.nudge_days, now, s.quote_reminders ? false : null)) {
    const f = await draftNudge(d.id, d.stage, s.nudge_days[0]);
    if (f) made.push(f);
  }
  return made;
}

// ── 3. Automatic reminders ──────────────────────────────────────────────────

// Sends one reminder, claimed first so two runs at once send one email.
async function sendReminder(quoteId, stage, firstStage) {
  const q = await loadQuote(quoteId);
  if (!q || q.accepted_at || q.declined_at) return null;
  // The link is the point of it: they accept from there.
  if (!quoteLink(q)) return null;
  const to = await customerEmailFor(q);
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return null;
  const words = templateNudge(q, stage === firstStage);
  const { rows: [f] } = await pool.query(
    `INSERT INTO quote_followups (quote_id, stage, to_email, subject, body, written_by, status, sent_at)
     VALUES ($1,$2,$3,$4,$5,'auto','sent',NOW()) ON CONFLICT (quote_id, stage) DO NOTHING RETURNING *`,
    [q.id, stage, to, words.subject, words.body]);
  if (!f) return null;
  try {
    const { html, text } = nudgeEmail(q, f);
    await sendMail({ to, replyTo: OFFICE_RECORDS_EMAIL, subject: f.subject, html, text });
    await logActivity({ type: 'quote_reminder_sent', entity_type: 'quote', entity_id: q.id, message: `Reminder sent to ${to} (${stage} days)` });
    return f;
  } catch (err) {
    // Not sent: taken back, so the next run tries again.
    await pool.query('DELETE FROM quote_followups WHERE id = $1', [f.id]);
    console.error(`[follow-ups] reminder for ${quoteNo(q)} failed:`, err.message);
    return null;
  }
}

async function runQuoteReminders({ now = new Date(), force = false } = {}) {
  const s = await auto.getSettings();
  if (!s.quote_reminders) return [];
  if (!force && !auto.customerHours(now)) return [];
  const sent = [];
  for (const d of await dueNudges(s.nudge_days, now, true)) {
    const f = await sendReminder(d.id, d.stage, s.nudge_days[0]);
    if (f) sent.push(f);
  }
  return sent;
}

// ── The office's side ───────────────────────────────────────────────────────

class FollowUpError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

async function listNudges(status = 'draft') {
  const { rows } = await pool.query(
    `SELECT f.*, q.quote_number, q.total, q.job_id, q.sent_at, q.public_token, q.accepted_at,
            c.name AS customer_name, u.name AS sent_by_name
       FROM quote_followups f
       JOIN quotes q ON q.id = f.quote_id
       LEFT JOIN customers c ON c.id = q.customer_id
       LEFT JOIN users u ON u.id = f.sent_by
      WHERE ($1 = 'all' OR f.status = $1)
      ORDER BY f.created_at DESC LIMIT 200`, [status]);
  return rows.map(r => ({ ...r, quote_label: quoteNo(r), link: quoteLink(r) }));
}

async function editNudge(id, { subject, body, to_email }) {
  const { rows: [f] } = await pool.query(
    `UPDATE quote_followups SET
        subject = COALESCE($2, subject), body = COALESCE($3, body), to_email = COALESCE($4, to_email)
      WHERE id = $1 AND status = 'draft' RETURNING *`,
    [id, subject ? String(subject).slice(0, 200) : null, body ? String(body).slice(0, 5000) : null,
      to_email ? String(to_email).trim().slice(0, 200) : null]);
  if (!f) throw new FollowUpError('That follow-up has already been sent or dismissed', 409);
  return f;
}

async function closeTodo(todoId, userId) {
  if (!todoId) return;
  await pool.query('UPDATE todos SET done = TRUE, done_at = NOW(), done_by = $2 WHERE id = $1 AND done = FALSE',
    [todoId, userId]).catch(() => {});
}

async function sendNudge(id, userId) {
  const { rows: [f] } = await pool.query(
    `UPDATE quote_followups SET status = 'sent', sent_at = NOW(), sent_by = $2
      WHERE id = $1 AND status = 'draft' RETURNING *`, [id, userId]);
  if (!f) throw new FollowUpError('That follow-up has already been sent or dismissed', 409);
  try {
    const q = await loadQuote(f.quote_id);
    if (q.accepted_at || q.declined_at) throw new FollowUpError('The customer has already answered this quote');
    if (!f.to_email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.to_email)) throw new FollowUpError('Add an email address to send it to');
    const { html, text } = nudgeEmail(q, f);
    await sendMail({ to: f.to_email, replyTo: OFFICE_RECORDS_EMAIL, subject: f.subject, html, text });
    await logActivity({ type: 'quote_followup_sent', entity_type: 'quote', entity_id: q.id, message: `Follow-up sent to ${f.to_email}` });
    await closeTodo(f.todo_id, userId);
    return { ...f, status: 'sent' };
  } catch (err) {
    await pool.query(`UPDATE quote_followups SET status = 'draft', sent_at = NULL, sent_by = NULL WHERE id = $1`, [id]);
    if (err instanceof FollowUpError) throw err;
    console.error('[follow-ups] sending failed:', err.message);
    throw new FollowUpError('The email could not be sent. Please try again.', 502);
  }
}

async function dismissNudge(id, userId) {
  const { rows: [f] } = await pool.query(
    `UPDATE quote_followups SET status = 'dismissed', sent_by = $2
      WHERE id = $1 AND status = 'draft' RETURNING *`, [id, userId]);
  if (!f) throw new FollowUpError('That follow-up has already been sent or dismissed', 409);
  await closeTodo(f.todo_id, userId);
  return f;
}

module.exports = {
  onCustomerView, runQuoteNudges, runQuoteReminders, sendReminder, dueNudges, draftNudge, usableNudge, templateNudge, nudgeEmail,
  listNudges, editNudge, sendNudge, dismissNudge, setNudgeWriter, FollowUpError,
};
