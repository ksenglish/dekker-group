// The switches for the follow-up and aftercare automations (Kyle, 28/12/2026).
//
// One settings row, 'automations'. Kyle's rule: every automatic email to a
// customer is off until an admin turns it on, so it can be tried first. Those
// are invoice_chaser, review_requests and service_reminders. The one
// exception is the plain quote reminder, which Kyle asked to start on
// (2/1/2027), for quotes sent from then on only. What only reaches
// the team (the quote-opened alert, the office's nudge drafts, the weekly cash
// email and the gallery's list of photos to approve) starts on, because nothing
// leaves the building until somebody presses Send or Publish.
const pool = require('../db/pool');

const KEY = 'automations';

const DEFAULTS = Object.freeze({
  // 1. Quotes
  quote_view_alert: true,        // email the salesperson when the customer first opens it
  quote_nudge_drafts: true,      // draft a friendly nudge for the office
  nudge_days: [3, 7],            // days after the quote was sent
  // CUSTOMER EMAIL, but on from the start at Kyle's word (2/1/2027), and
  // only for quotes sent after it was added (quotes.auto_reminders).
  quote_reminders: true,         // email the customer a plain reminder with the quote link
  // 3. Invoices
  invoice_chaser: false,         // CUSTOMER EMAIL
  chase_days: [3, 14, 30],       // days after the due date
  weekly_cash_email: true,       // Monday 7am, to the office
  // 4. Reviews and referrals
  review_requests: false,        // CUSTOMER EMAIL
  review_delay_days: 2,          // after the job is both complete and paid
  google_review_url: '',
  referral_offer: 'Know someone who needs a hand? Send them our way with your referral link. '
    + 'If they go ahead, we\'ll send you a $50 Prezzy card to say thanks.',
  gallery_candidates: true,      // offer a completed job's after photos for the website
  // 5. Heat pump service
  service_reminders: false,      // CUSTOMER EMAIL
  service_months: 12,
  service_notice_days: 21,       // how long before the due date the email goes
});

const CUSTOMER_EMAILS = ['quote_reminders', 'invoice_chaser', 'review_requests', 'service_reminders'];

const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const int = (v, d, lo, hi) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : d;
};
// A short list of whole days, in order, no repeats.
const days = (v, d, lo, hi, max) => {
  if (!Array.isArray(v)) return d;
  const out = [...new Set(v.map(x => Math.round(Number(x))).filter(n => Number.isFinite(n) && n >= lo && n <= hi))]
    .sort((a, b) => a - b).slice(0, max);
  return out.length ? out : d;
};
const url = v => {
  const s = String(v || '').trim();
  return /^https:\/\/[^\s<>"']{4,500}$/i.test(s) ? s : '';
};

function normalise(o = {}, base = DEFAULTS) {
  return {
    quote_view_alert: bool(o.quote_view_alert, base.quote_view_alert),
    quote_nudge_drafts: bool(o.quote_nudge_drafts, base.quote_nudge_drafts),
    quote_reminders: bool(o.quote_reminders, base.quote_reminders),
    nudge_days: days(o.nudge_days, base.nudge_days, 1, 60, 4),
    invoice_chaser: bool(o.invoice_chaser, base.invoice_chaser),
    chase_days: days(o.chase_days, base.chase_days, 1, 120, 5),
    weekly_cash_email: bool(o.weekly_cash_email, base.weekly_cash_email),
    review_requests: bool(o.review_requests, base.review_requests),
    review_delay_days: int(o.review_delay_days, base.review_delay_days, 0, 30),
    google_review_url: o.google_review_url === undefined ? base.google_review_url : url(o.google_review_url),
    referral_offer: o.referral_offer === undefined ? base.referral_offer
      : String(o.referral_offer || '').trim().slice(0, 600),
    gallery_candidates: bool(o.gallery_candidates, base.gallery_candidates),
    service_reminders: bool(o.service_reminders, base.service_reminders),
    service_months: int(o.service_months, base.service_months, 1, 36),
    service_notice_days: int(o.service_notice_days, base.service_notice_days, 3, 90),
  };
}

async function getSettings() {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key = $1', [KEY]);
  return normalise(rows[0]?.value || {});
}

// What isn't given is kept. A review request needs somewhere to send people.
async function saveSettings(change = {}) {
  const next = normalise(change, await getSettings());
  if (next.review_requests && !next.google_review_url) {
    const err = new Error('Paste your Google review link before turning review requests on');
    err.status = 400;
    throw err;
  }
  await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [KEY, JSON.stringify(next)]);
  return next;
}

// ── Shared helpers for the emails ───────────────────────────────────────────

const TZ = 'Pacific/Auckland';
const nzDate = (at = new Date()) => at.toLocaleDateString('en-CA', { timeZone: TZ });
const nzHour = (at = new Date()) =>
  Number(at.toLocaleString('en-US', { timeZone: TZ, hour: '2-digit', hour12: false })) % 24;
const nzWeekday = (at = new Date()) => at.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' });
// Customers hear from us in office hours on a weekday, not at 3am on Sunday.
const customerHours = (at = new Date()) =>
  !['Sat', 'Sun'].includes(nzWeekday(at)) && nzHour(at) >= 9 && nzHour(at) < 17;

const escapeHtml = s => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const firstName = s => String(s || '').trim().split(/\s+/)[0] || 'there';

// Plain paragraphs to simple HTML, links kept clickable.
function paragraphs(text) {
  return String(text || '').split(/\n{2,}/).map(p => `<p style="margin:0 0 14px;">${
    escapeHtml(p).replace(/\n/g, '<br>').replace(/(https:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</p>`).join('');
}

function button(href, label, colour = '#2563eb') {
  return `<p style="margin:18px 0;"><a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 22px;background:${colour};color:#ffffff;border-radius:8px;font-weight:700;text-decoration:none;">${escapeHtml(label)}</a></p>`;
}

const wrap = inner => `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1f2937;max-width:560px;">${inner}</div>`;

const money = cents => `$${(Number(cents || 0) / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// A to-do on the office's list, so the work is waiting where they look.
async function raiseTodo({ description, notes = '', jobId = null }) {
  const { resolveOfficeUsers } = require('../utils/jobNoteNotify');
  const office = await resolveOfficeUsers().catch(() => []);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [todo] } = await client.query(
      `INSERT INTO todos (description, notes, job_id, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
      [description.slice(0, 500), notes, jobId, office[0]?.id || null]);
    for (const u of office) {
      await client.query(
        'INSERT INTO todo_assignees (todo_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [todo.id, u.id]);
    }
    await client.query('COMMIT');
    return todo.id;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[automations] to-do failed:', err.message);
    return null;
  } finally { client.release(); }
}

module.exports = {
  raiseTodo, KEY, DEFAULTS, CUSTOMER_EMAILS, getSettings, saveSettings, normalise,
  TZ, nzDate, nzHour, nzWeekday, customerHours, escapeHtml, firstName, paragraphs, button, wrap, money, addDays,
};
