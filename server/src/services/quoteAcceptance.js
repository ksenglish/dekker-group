// Deposits, the customer booking their installation, and the final invoice
// (Kyle, 23/12/2026). Off unless switched on: the default is in Settings ›
// Integrations (off), and each job has its own switch that overrides it
// (jobs.billing_automation; empty follows the default). On a job where it's on:
//
//   1. Quote accepted → a DRAFT deposit invoice: the quote's lines at the job
//      type's deposit percentage (Settings › Job Types), clearly a deposit.
//      Nothing is sent: an admin checks it and sends it.
//   2. Deposit invoice emailed → the email carries a link for the customer to
//      pick their installation date (if the booking link is switched on): the
//      working days, after the lead time, when enough of the crew who do that
//      kind of job are free for the job's labour hours. Choosing one books
//      the crew into the diary.
//   3. Job marked complete → a DRAFT final invoice from all the job's lines
//      (variations included). If the deposit has been paid (asked of Xero,
//      where the deposit is there), a line takes it off; only what has been
//      paid comes off. If it shows unpaid, the final bills the job in full and
//      says so at the top, for the admin to check Xero before approving; once
//      the final is approved (sent, or authorised in Xero), the unpaid
//      deposit is voided in Xero. Never before.
//
// The crew: everyone active tagged in Users with the job's type (users.trades).
// Free: nothing in the diary for them that day. Weekends, NZ public holidays
// and the business closures in Settings are never offered.
//
// The labour: the on-site labour hours in the calculator (the job's
// proposal), as labour is usually built into the quote's prices; else the
// quote's lines charged by the hour. None: one full day. The crew is 2 at 8
// hours a day unless the calculator (People on the job) or the job says
// otherwise. The first date offered is the
// lead time (5 working days) after today.
//
// Each step happens once, and a failure is logged and never stops the quote
// being accepted or the job being completed.
const crypto = require('crypto');
const pool = require('../db/pool');
const { greetingName } = require('../utils/greeting');
const { appUrl } = require('../utils/appUrl');
const { logActivity } = require('../utils/activity');
const { findJobType } = require('./jobTypes');

const SETTING_KEY = 'quote_acceptance';
const DEFAULTS = {
  default_on: false,       // for jobs whose own switch isn't set
  deposit_due_days: 3,     // Kyle, 24/12/2026: deposits due within 3 days
  booking_enabled: false,
  lead_days: 5,            // working days before the first date offered (Kyle, 24/12/2026)
  window_days: 42,         // how far past the lead time dates are offered
  crew_per_job: 2,         // crew booked onto a job, unless the job says otherwise (up to 3 or 4)
  hours_per_day: 8,
};
const FINAL_DUE_DAYS = 7;
const MAX_JOB_DAYS = 15;
// The first 10 free dates (Kyle, 26/12/2026).
const MAX_OFFERED = 10;
const GST_RATE = 0.15;

class SettingsError extends Error { constructor(m) { super(m); this.status = 400; } }
class BookingError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

const intIn = (v, lo, hi) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : undefined;
};
const numIn = (v, lo, hi) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > lo && n <= hi ? Math.round(n * 100) / 100 : undefined;
};

async function getSettings() {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key = $1', [SETTING_KEY]);
  const v = rows[0]?.value && typeof rows[0].value === 'object' ? rows[0].value : {};
  return {
    ...DEFAULTS,
    ...Object.fromEntries(Object.keys(DEFAULTS).filter(k => v[k] !== undefined).map(k => [k, v[k]])),
    default_on: v.default_on === true,
    booking_enabled: v.booking_enabled === true,
  };
}

// What isn't given is kept. The booking link can't go on without a lead time.
async function saveSettings(change = {}) {
  const next = { ...(await getSettings()) };
  const checks = {
    deposit_due_days: [intIn(change.deposit_due_days, 0, 90), 'The deposit is due in 0 to 90 days.'],
    lead_days: [intIn(change.lead_days, 0, 120), 'The lead time is 0 to 120 working days.'],
    window_days: [intIn(change.window_days, 7, 365), 'Dates are offered over 7 to 365 days.'],
    crew_per_job: [intIn(change.crew_per_job, 1, 20), 'The crew per job is 1 to 20 people.'],
    hours_per_day: [numIn(change.hours_per_day, 0, 24), 'A working day is up to 24 hours.'],
  };
  for (const [key, [value, msg]] of Object.entries(checks)) {
    if (!(key in change)) continue;
    if (value === undefined) throw new SettingsError(msg);
    if (value === null && key !== 'lead_days') throw new SettingsError(msg);
    next[key] = value;
  }
  if ('default_on' in change) next.default_on = change.default_on === true;
  if ('booking_enabled' in change) next.booking_enabled = change.booking_enabled === true;
  if (next.booking_enabled && next.lead_days == null) {
    throw new SettingsError('Set the lead time before switching the booking link on.');
  }
  await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [SETTING_KEY, JSON.stringify(next)]);
  return getSettings();
}

// ── On or off, job by job ────────────────────────────────────────────────────

const isOn = (job, s) => (job?.billing_automation ?? s.default_on) === true;

// The job's switch: { setting: true | false | null, default_on, on }.
async function jobSetting(jobId) {
  const { rows: [job] } = await pool.query(
    `SELECT j.id, j.type, j.billing_automation, j.crew_size FROM jobs j WHERE j.id = $1`, [jobId]);
  if (!job) return null;
  const s = await getSettings();
  const type = job.type ? await findJobType(job.type) : null;
  const { rows: [calc] } = await pool.query(
    `SELECT crew_size FROM job_proposals WHERE job_id = $1 AND crew_size IS NOT NULL
      ORDER BY updated_at DESC LIMIT 1`, [jobId]);
  return {
    calculator_crew: calc?.crew_size ?? null,
    setting: job.billing_automation, default_on: s.default_on, on: isOn(job, s),
    job_type: job.type || null, deposit_percent: type?.deposit_percent ?? null,
    booking_enabled: s.booking_enabled,
    crew_size: job.crew_size, crew_per_job: s.crew_per_job,
  };
}

// change: { setting: true | false | null, crew_size: 1-6 | null }; what isn't
// given is kept. crew_size: how many to book on this job (empty: the default).
async function setJobSetting(jobId, change = {}) {
  const sets = [], vals = [];
  if ('setting' in change) {
    const v = change.setting;
    if (v !== true && v !== false && v !== null) throw new SettingsError('On, off, or follow the default.');
    vals.push(v); sets.push(`billing_automation = $${vals.length}`);
  }
  if ('crew_size' in change) {
    const v = intIn(change.crew_size, 1, 6);
    if (v === undefined) throw new SettingsError('The crew for a job is 1 to 6 people.');
    vals.push(v); sets.push(`crew_size = $${vals.length}`);
  }
  if (!sets.length) return jobSetting(jobId);
  vals.push(jobId);
  const { rowCount } = await pool.query(
    `UPDATE jobs SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length}`, vals);
  return rowCount ? jobSetting(jobId) : null;
}

// ── Dates (all NZ days, as YYYY-MM-DD) ───────────────────────────────────────

const todayNz = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());
const addDays = (ymd, n) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const weekday = ymd => new Date(`${ymd}T00:00:00Z`).getUTCDay();

async function closures(db = pool) {
  const { rows } = await db.query(`SELECT value FROM settings WHERE key = 'business_closures'`);
  return (Array.isArray(rows[0]?.value) ? rows[0].value : []).filter(c => c?.from && c?.to);
}
// New Zealand's national public holidays, Mondayised as the law has it. Not
// the regional anniversary days, which differ by region: add yours as a
// business closure in Settings.
const ymdOf = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const nthMonday = (y, m, n) => {
  let d = ymdOf(y, m, 1);
  while (weekday(d) !== 1) d = addDays(d, 1);
  return addDays(d, 7 * (n - 1));
};
function easterSunday(y) { // the Gregorian computus
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return ymdOf(y, month, day);
}
// Matariki is set by law, year by year (Te Kāhui o Matariki Public Holiday Act 2022).
const MATARIKI = { 2025: '2025-06-20', 2026: '2026-07-10', 2027: '2027-06-25', 2028: '2028-07-14', 2029: '2029-07-06', 2030: '2030-06-21' };
const holidayCache = new Map();
function nzHolidays(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const out = new Set();
  const isWeekend = d => weekday(d) === 0 || weekday(d) === 6;
  // A holiday on a weekend moves to the next weekday that isn't one already.
  const mondayise = days => {
    for (const d of days) if (!isWeekend(d)) out.add(d);
    let next = days[days.length - 1];
    for (const d of days) {
      if (!isWeekend(d)) continue;
      do { next = addDays(next, 1); } while (isWeekend(next) || out.has(next));
      out.add(next);
    }
  };
  mondayise([ymdOf(y, 1, 1), ymdOf(y, 1, 2)]);
  mondayise([ymdOf(y, 2, 6)]);
  const easter = easterSunday(y);
  out.add(addDays(easter, -2)).add(addDays(easter, 1));
  mondayise([ymdOf(y, 4, 25)]);
  out.add(nthMonday(y, 6, 1));
  if (MATARIKI[y]) out.add(MATARIKI[y]);
  out.add(nthMonday(y, 10, 4));
  mondayise([ymdOf(y, 12, 25), ymdOf(y, 12, 26)]);
  holidayCache.set(y, out);
  return out;
}
const isPublicHoliday = ymd => nzHolidays(Number(ymd.slice(0, 4))).has(ymd);

const isWorkingDay = (ymd, shut) => weekday(ymd) !== 0 && weekday(ymd) !== 6
  && !isPublicHoliday(ymd) && !shut.some(c => ymd >= c.from && ymd <= c.to);

const niceDate = ymd => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-NZ',
  { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// ── The job ──────────────────────────────────────────────────────────────────

async function loadQuote(where, value, db = pool) {
  const { rows: [q] } = await db.query(
    `SELECT q.id, q.quote_number, q.job_id, q.customer_id, q.status, q.subtotal, q.gst, q.total,
            q.deposit_invoice_id, q.booking_token, q.booking_sent_at, q.booked_at,
            to_char(q.booked_date, 'YYYY-MM-DD') AS booked_date, q.theme_id,
            q.notes AS quote_notes,
            c.name AS customer_name, c.email AS customer_email, c.contact_name AS customer_contact_name,
            q.created_by, j.site_address AS job_site_address,
            j.type AS job_type, j.job_number, j.status AS job_status, j.billing_automation,
            -- How many to book: the job's own setting, else the calculator's
            -- (the proposal the quote came from, else the job's), else the default.
            COALESCE(j.crew_size,
              (SELECT p.crew_size FROM job_proposals p WHERE p.quoted_on = q.id AND p.crew_size IS NOT NULL
                ORDER BY p.updated_at DESC LIMIT 1),
              (SELECT p.crew_size FROM job_proposals p WHERE p.job_id = q.job_id AND p.crew_size IS NOT NULL
                ORDER BY p.updated_at DESC LIMIT 1)) AS crew_size
       FROM quotes q
       LEFT JOIN customers c ON c.id = q.customer_id
       LEFT JOIN jobs j ON j.id = q.job_id
      WHERE ${where} = $1`, [value]);
  return q || null;
}
const quoteNo = q => (q.quote_number ? `QT-${String(q.quote_number).padStart(4, '0')}` : `Q-${String(q.id).slice(0, 8).toUpperCase()}`);

// Hours of labour for the job. Labour is usually built into the quote's
// prices, so it's taken from the calculator (the job's proposal, which keeps
// labour hours separate: Kyle, 24/12/2026): the hours on its on-site labour
// rows (Builder Labour, Labourer...), not travel, delivery, subcontractors,
// admin and the like. The proposals the quote was made from, else the job's.
// Failing that, the quote's lines charged by the hour. 0: none known.
const ONSITE = /labou?r|builder|installer|carpenter|apprentice/i;
const NOT_ONSITE = /travel|deliver|sub.?contract|admin|sales|waste|safety|operator/i;
const HOURS_UNIT = /^\s*(h|hr|hrs|hour|hours|man\s*hours?)\s*$/i;
async function labourHours(quoteId, db = pool) {
  const calc = async (where, id) => {
    const { rows } = await db.query(
      `SELECT l.label, l.quantity FROM job_proposal_labour l JOIN job_proposals p ON p.id = l.proposal_id
        WHERE ${where} = $1`, [id]);
    return rows.filter(r => ONSITE.test(r.label || '') && !NOT_ONSITE.test(r.label || ''))
      .reduce((sum, r) => sum + (Number(r.quantity) || 0), 0);
  };
  const fromQuote = await calc('p.quoted_on', quoteId);
  if (fromQuote > 0) return fromQuote;
  const { rows: [q] } = await db.query('SELECT job_id FROM quotes WHERE id = $1', [quoteId]);
  const fromJob = q?.job_id ? await calc('p.job_id', q.job_id) : 0;
  if (fromJob > 0) return fromJob;
  const { rows } = await db.query(
    `SELECT li.quantity, p.unit, p.category
       FROM line_items li LEFT JOIN products p ON p.id = li.product_id
      WHERE li.quote_id = $1`, [quoteId]);
  return rows
    .filter(r => HOURS_UNIT.test(r.unit || '') || (/labou?r/i.test(r.category || '') && !/each|item|lot|job/i.test(r.unit || '')))
    .reduce((sum, r) => sum + (Number(r.quantity) || 0), 0);
}

async function crewFor(jobType, db = pool) {
  if (!jobType) return [];
  const { rows } = await db.query(
    `SELECT id, name FROM users
      WHERE is_active AND $1 = ANY(trades) ORDER BY name`, [jobType]);
  return rows;
}

// What the job needs: how many of the crew, for how many working days.
// jobCrew: the job's own crew size, else the default (crew_per_job).
function sizeJob(hours, crewSize, s, jobCrew = null) {
  const team = Math.max(1, Math.min(jobCrew || s.crew_per_job, crewSize));
  const need = hours > 0 ? hours : team * s.hours_per_day;
  const days = Math.min(MAX_JOB_DAYS, Math.max(1, Math.ceil(need / (team * s.hours_per_day))));
  return { team, days, hours: need, fromQuote: hours > 0 };
}

// Who of the crew is booked, day by day, over [from, to].
async function busyByDay(userIds, from, to, db = pool) {
  const { rows } = await db.query(
    `SELECT user_id, to_char(scheduled_date, 'YYYY-MM-DD') AS day
       FROM schedules WHERE user_id = ANY($1::uuid[]) AND scheduled_date BETWEEN $2 AND $3`,
    [userIds, from, to]);
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.day)) out.set(r.day, new Set());
    out.get(r.day).add(r.user_id);
  }
  return out;
}

// The working days a job starting on `start` runs over.
function runOf(start, days, shut) {
  const out = [];
  let d = start;
  for (let guard = 0; out.length < days && guard < 400; guard++, d = addDays(d, 1)) {
    if (isWorkingDay(d, shut)) out.push(d);
  }
  return out;
}

// The dates to offer, and what the job was sized at.
async function availability(q, s, db = pool) {
  const crew = await crewFor(q.job_type, db);
  if (!crew.length) return { dates: [], crew, why: `Nobody is tagged in Users as doing ${q.job_type || 'this kind of'} work.` };
  const size = sizeJob(await labourHours(q.id, db), crew.length, s, q.crew_size);
  const shut = await closures(db);
  // The lead time is in working days: from today, the first date offered is
  // that many working days on (5 working days: a week).
  let first = todayNz();
  for (let n = 0, guard = 0; n < (s.lead_days ?? 0) && guard < 400; guard++) {
    first = addDays(first, 1);
    if (isWorkingDay(first, shut)) n++;
  }
  const last = addDays(first, s.window_days);
  const busy = await busyByDay(crew.map(c => c.id), first, addDays(last, MAX_JOB_DAYS * 3), db);
  const freeOn = day => crew.filter(c => !busy.get(day)?.has(c.id));
  const dates = [];
  for (let d = first; d <= last && dates.length < MAX_OFFERED; d = addDays(d, 1)) {
    if (!isWorkingDay(d, shut)) continue;
    const run = runOf(d, size.days, shut);
    if (run.length === size.days && run.every(day => freeOn(day).length >= size.team)) dates.push(d);
  }
  return { dates, crew, size, freeOn, shut };
}

// ── 1. Quote accepted: the draft deposit invoice ─────────────────────────────

const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plainText = html => String(html || '')
  .replace(/<\s*(br|\/p|\/div|\/li)\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
const invNo = inv => (inv.invoice_number
  ? `INV-${String(inv.invoice_number).padStart(4, '0')}` : `INV-${String(inv.id).slice(0, 8).toUpperCase()}`);
const money = cents => `$${(Number(cents) / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const totalsOf = items => {
  const subtotal = items.reduce((t, i) => t + Math.round((Number(i.quantity) || 0) * (Number(i.unit_price) || 0)), 0);
  const gst = Math.round(subtotal * GST_RATE);
  return { subtotal, gst, total: subtotal + gst };
};

// The quote's lines, each at the deposit share of its price, and labelled so.
async function makeDepositInvoice(q, pct, s) {
  const { rows: quoteLines } = await pool.query(
    `SELECT description, quantity, unit_price, product_id FROM line_items
      WHERE quote_id = $1 ORDER BY created_at, id`, [q.id]);
  const lines = quoteLines.map(l => ({
    description: `${String(l.description || '').trim() || 'Item'} (${pct}% deposit)`,
    quantity: Number(l.quantity) || 0,
    unit_price: Math.round((Number(l.unit_price) || 0) * pct / 100),
    product_id: l.product_id || null,
  }));
  const t = totalsOf(lines);
  if (!(t.subtotal > 0)) return { skipped: 'the quote comes to nothing, so there is no deposit' };
  const about = plainText(q.quote_notes);
  const notes = [
    `DEPOSIT INVOICE: ${pct}% of quote ${quoteNo(q)}.`,
    about ? about.slice(0, 1500) : '',
    'The balance is invoiced when the job is complete, less this deposit.',
  ].filter(Boolean).join('\n\n');
  const type = q.job_type ? await findJobType(q.job_type) : null;
  const { rows: [inv] } = await pool.query(
    `INSERT INTO invoices (job_id, quote_id, customer_id, status, subtotal, gst, total, due_date, theme_id,
                           notes, is_deposit, line_items_snapshot)
     VALUES ($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,TRUE,$10) RETURNING id, invoice_number`,
    [q.job_id, q.id, q.customer_id, t.subtotal, t.gst, t.total, addDays(todayNz(), s.deposit_due_days ?? 7),
      q.theme_id || type?.theme_id || null, notes, JSON.stringify(lines)]);
  // Claimed, so accepting twice never makes two.
  const { rowCount } = await pool.query(
    'UPDATE quotes SET deposit_invoice_id = $1 WHERE id = $2 AND deposit_invoice_id IS NULL', [inv.id, q.id]);
  if (!rowCount) { await pool.query('DELETE FROM invoices WHERE id = $1', [inv.id]); return { skipped: 'already made' }; }
  await logActivity({ type: 'deposit_invoice_drafted', entity_type: 'invoice', entity_id: inv.id,
    message: `Draft deposit invoice ${invNo(inv)} (${pct}% of quote ${quoteNo(q)}, ${money(t.total)} incl. GST) made when the quote was accepted. Check it and send it.` });
  return { invoiceId: inv.id, total: t.total };
}

async function onAccepted(quoteId) {
  const s = await getSettings();
  const q = await loadQuote('q.id', quoteId);
  if (!q || q.status !== 'accepted') return { skipped: 'not accepted' };
  if (!q.job_id) return { skipped: 'the quote is not on a job' };
  if (!isOn(q, s)) return { skipped: 'switched off for this job' };
  if (q.deposit_invoice_id) return { skipped: 'already has a deposit invoice' };
  const type = q.job_type ? await findJobType(q.job_type) : null;
  const pct = Number(type?.deposit_percent);
  if (!(pct > 0)) return { skipped: `no deposit % set for ${q.job_type || 'this job type'}` };
  return makeDepositInvoice(q, pct, s);
}

// ── 2. The deposit invoice emailed: the booking link goes with it ────────────

function bookingHtml(url, s) {
  return `<p><strong>Pick your installation date:</strong> choose the start date that suits you from the days our team is free${s.lead_days ? ` (from ${s.lead_days} working days out, so your materials have time to arrive)` : ''}.</p>
<p><a href="${esc(url)}">Choose your installation date</a></p>`;
}

// For invoiceEmail.js: the paragraph to add to a deposit invoice's email, or
// null when there's no link to send (not a deposit, switched off, already
// booked, the app's address unknown).
async function bookingForEmail(inv) {
  if (!inv?.is_deposit) return null;
  const s = await getSettings();
  if (!s.booking_enabled || !appUrl()) return null;
  const q = await loadQuote('q.deposit_invoice_id', inv.id);
  if (!q || q.status !== 'accepted' || !q.job_id || q.booked_date || !isOn(q, s)) return null;
  let token = q.booking_token;
  if (!token) {
    token = crypto.randomUUID();
    await pool.query('UPDATE quotes SET booking_token = $1 WHERE id = $2 AND booking_token IS NULL', [token, q.id]);
    token = (await loadQuote('q.id', q.id)).booking_token;
  }
  return { html: bookingHtml(`${appUrl()}/book/${token}`, s), quoteId: q.id };
}

async function bookingSent(quoteId, to) {
  await pool.query('UPDATE quotes SET booking_sent_at = NOW() WHERE id = $1', [quoteId]);
  await logActivity({ type: 'booking_link_sent', entity_type: 'quote', entity_id: quoteId,
    message: `Installation booking link emailed to ${to} with the deposit invoice` });
}

// ── 3. Job complete: the draft final invoice ─────────────────────────────────

// How much of a deposit invoice the customer has paid, in cents incl. GST.
// Xero is asked where the deposit is there, as payments are reconciled there;
// otherwise, or if Xero can't be reached, what the app has recorded.
async function depositPaid(dep) {
  const { rows: [p] } = await pool.query(
    'SELECT COALESCE(SUM(amount), 0)::bigint AS paid FROM invoice_payments WHERE invoice_id = $1', [dep.id]);
  const app = dep.status === 'paid' ? Math.max(Number(p.paid), Number(dep.total)) : Number(p.paid);
  if (dep.xero_invoice_id) {
    try {
      const xero = require('../utils/xero');
      const conn = await xero.getXeroConnection();
      if (conn?.tenantId) {
        const x = await xero.getInvoice(dep.xero_invoice_id);
        const status = String(x?.status || '').toUpperCase();
        if (status === 'PAID') return { cents: Number(dep.total), source: 'Xero', status };
        const cents = Math.round(((Number(x?.amountPaid) || 0) + (Number(x?.amountCredited) || 0)) * 100);
        return { cents, source: 'Xero', status };
      }
    } catch (err) {
      console.error('[final invoice] could not ask Xero about the deposit:', err.message);
      return { cents: app, source: 'the app (Xero could not be reached)' };
    }
  }
  return { cents: app, source: 'the app' };
}

async function onJobComplete(jobId) {
  const s = await getSettings();
  const { rows: [job] } = await pool.query(
    `SELECT id, customer_id, type, billing_automation, auto_final_invoice_id FROM jobs WHERE id = $1`, [jobId]);
  if (!job || !isOn(job, s)) return { skipped: 'switched off for this job' };
  if (job.auto_final_invoice_id) return { skipped: 'already drafted' };
  if (!job.customer_id) return { skipped: 'no customer' };
  // From a quote, not an estimate (Kyle, 2/1/2027): an estimate's final bill
  // is worked out by hand. The job's accepted quote, by the word its theme
  // heads it with (the default theme where it has none).
  const { rows: [quote] } = await pool.query(
    `SELECT q.id, COALESCE(t.document_type, (SELECT d.document_type FROM document_themes d
                                               WHERE d.is_default LIMIT 1), 'Quote') AS document_type
       FROM quotes q LEFT JOIN document_themes t ON t.id = q.theme_id
      WHERE q.job_id = $1 AND q.accepted_at IS NOT NULL
      ORDER BY q.accepted_at DESC LIMIT 1`, [jobId]);
  if (!quote) return { skipped: 'no accepted quote' };
  if (quote.document_type === 'Estimate') return { skipped: 'an estimate, not a quote' };
  // One being drafted by hand already: that's the office doing the final.
  const { rows: [drafting] } = await pool.query(
    `SELECT id FROM invoices WHERE job_id = $1 AND NOT is_deposit AND status = 'draft' LIMIT 1`, [jobId]);
  if (drafting) return { skipped: 'the job already has a draft invoice' };
  // Invoices already raised (sent, paid, overdue) come off, in full: the
  // customer has been billed for them already, paid or not.
  const { rows: raised } = await pool.query(
    `SELECT id, invoice_number, subtotal, total FROM invoices
      WHERE job_id = $1 AND NOT is_deposit AND status NOT IN ('draft', 'cancelled')
      ORDER BY created_at`, [jobId]);
  const prior = raised.filter(r => Number(r.subtotal) > 0)
    .map(r => ({ id: r.id, number: invNo(r), amount: Number(r.subtotal) }));
  const { rows: [{ n }] } = await pool.query(
    'SELECT COUNT(*)::int AS n FROM line_items WHERE job_id = $1 AND quote_id IS NULL', [jobId]);
  if (!n) return { skipped: 'the job has no line items' };

  const { rows: [dep] } = await pool.query(
    `SELECT * FROM invoices WHERE job_id = $1 AND is_deposit AND status <> 'cancelled'
      ORDER BY created_at DESC LIMIT 1`, [jobId]);
  let credit = 0, note = null, voidOnApproval = false;
  if (dep) {
    const paid = await depositPaid(dep);
    const depNo = invNo(dep);
    if (paid.cents >= Number(dep.total)) {
      credit = Number(dep.subtotal);
    } else if (paid.cents > 0) {
      credit = Math.round(paid.cents * Number(dep.subtotal) / Number(dep.total));
      note = `Deposit ${depNo} is only part paid (${money(paid.cents)} of ${money(dep.total)}, per ${paid.source}), so only the paid part is taken off. Check Xero before approving.`;
    } else {
      voidOnApproval = true;
      note = `Deposit ${depNo} shows unpaid (per ${paid.source}), so this invoice bills the job in full with no deposit taken off. Check Xero before approving: the payment may not be reconciled yet. When this invoice is approved (sent, or authorised in Xero), the app voids the unpaid deposit ${depNo} in Xero.`;
    }
  }
  if (prior.length) {
    const said = `Already invoiced and taken off: ${prior.map(p => `${p.number} (${money(Math.round(p.amount * (1 + GST_RATE)))})`).join(', ')}.`;
    note = note ? `${note} ${said}` : said;
  }
  const type = job.type ? await findJobType(job.type) : null;
  const { rows: [inv] } = await pool.query(
    `INSERT INTO invoices (job_id, customer_id, status, subtotal, gst, total, due_date, theme_id,
                           deposit_invoice_id, deposit_credit, review_note, void_deposit_on_approval, xero_account_code,
                           prior_credits)
     VALUES ($1,$2,'draft',0,0,0,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, invoice_number`,
    [jobId, job.customer_id, addDays(todayNz(), FINAL_DUE_DAYS), type?.theme_id || null,
      dep?.id || null, credit, note, voidOnApproval,
      // The deposit's sales account, so the deposit taken off comes out of
      // the account it went into.
      dep?.xero_account_code || null, prior.length ? JSON.stringify(prior) : null]);
  const { rowCount } = await pool.query(
    'UPDATE jobs SET auto_final_invoice_id = $1 WHERE id = $2 AND auto_final_invoice_id IS NULL', [inv.id, jobId]);
  if (!rowCount) { await pool.query('DELETE FROM invoices WHERE id = $1', [inv.id]); return { skipped: 'already drafted' }; }
  // Its totals, from the job's lines less the deposit.
  const found = await require('./invoiceDocument').current(inv.id);
  await logActivity({ type: 'final_invoice_drafted', entity_type: 'invoice', entity_id: inv.id,
    message: `Draft final invoice ${invNo(inv)} (${money(found?.inv.total ?? 0)} incl. GST) made when the job was completed${dep ? (credit ? `, less deposit ${invNo(dep)}` : `; deposit ${invNo(dep)} shows unpaid, so it is not taken off`) : ''}${prior.length ? `, less ${prior.map(p => p.number).join(', ')} already invoiced` : ''}. Check it and send it.` });
  return { invoiceId: inv.id, credit, prior, flagged: !!note, voidOnApproval };
}

// ── The final invoice approved: void the unpaid deposit ──────────────────────

// Called when an invoice leaves draft (emailed, marked sent, authorised in
// Xero). Only a final invoice drafted with the deposit unpaid does anything,
// and only once. The deposit is asked about again first: paid since, it's
// left alone and the invoice says a credit note is needed.
async function onFinalApproved(invoiceId) {
  const { rows: [fin] } = await pool.query(
    `UPDATE invoices SET void_deposit_on_approval = false
      WHERE id = $1 AND void_deposit_on_approval RETURNING id, invoice_number, deposit_invoice_id`, [invoiceId]);
  if (!fin?.deposit_invoice_id) return { skipped: 'nothing to void' };
  const { rows: [dep] } = await pool.query('SELECT * FROM invoices WHERE id = $1', [fin.deposit_invoice_id]);
  if (!dep || dep.status === 'cancelled') return { skipped: 'the deposit is already cancelled' };
  const depNo = invNo(dep);
  const say = async (note, message) => {
    await pool.query('UPDATE invoices SET review_note = $1, updated_at = NOW() WHERE id = $2', [note, fin.id]);
    await logActivity({ type: 'deposit_void', entity_type: 'invoice', entity_id: dep.id, message });
  };
  try {
    const paid = await depositPaid(dep);
    if (paid.cents > 0) {
      await say(`Deposit ${depNo} was paid after this invoice was drafted, so this invoice bills the job in full. Raise a credit note in Xero for the ${money(paid.cents)} paid.`,
        `Deposit ${depNo} not voided: it has been paid (${money(paid.cents)}). Final invoice ${invNo(fin)} bills in full, so a credit note is needed.`);
      return { voided: false, paid: paid.cents };
    }
    if (dep.xero_invoice_id) {
      const xero = require('../utils/xero');
      const x = await xero.getInvoice(dep.xero_invoice_id);
      const status = String(x?.status || '').toUpperCase();
      if (status === 'DRAFT' || status === 'SUBMITTED') await xero.createOrUpdateInvoice({ status: 'DELETED' }, dep.xero_invoice_id);
      else if (status === 'AUTHORISED') await xero.createOrUpdateInvoice({ status: 'VOIDED' }, dep.xero_invoice_id);
      else if (status !== 'VOIDED' && status !== 'DELETED') throw new Error(`it is ${status.toLowerCase() || 'in an unknown state'} in Xero`);
    }
    await pool.query(`UPDATE invoices SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND status <> 'paid'`, [dep.id]);
    await say(`Deposit ${depNo} was unpaid, so it has been ${dep.xero_invoice_id ? 'voided in Xero and ' : ''}cancelled. This invoice bills the job in full.`,
      `Unpaid deposit ${depNo} ${dep.xero_invoice_id ? 'voided in Xero and ' : ''}cancelled, as final invoice ${invNo(fin)} (approved) bills the job in full`);
    return { voided: true };
  } catch (err) {
    console.error('[final invoice] voiding the deposit failed:', err.message);
    await say(`Couldn't void unpaid deposit ${depNo} in Xero (${err.message}). Void it in Xero, as this invoice bills the job in full.`,
      `Voiding unpaid deposit ${depNo} failed: ${err.message}`).catch(() => {});
    return { voided: false, error: err.message };
  }
}

// ── The customer's booking page ──────────────────────────────────────────────

async function publicView(token) {
  if (!/^[0-9a-f-]{36}$/i.test(String(token || ''))) throw new BookingError('Not found', 404);
  const q = await loadQuote('q.booking_token', token);
  if (!q || q.status !== 'accepted') throw new BookingError('Not found', 404);
  const base = { quote: quoteNo(q), customer: greetingName({ contact_name: q.customer_contact_name, customer_name: q.customer_name }, ''), job_type: q.job_type };
  if (q.booked_date) return { ...base, booked: true, booked_date: q.booked_date, booked_label: niceDate(q.booked_date) };
  const s = await getSettings();
  if (!s.booking_enabled || !isOn(q, s)) return { ...base, closed: true, dates: [] };
  const a = await availability(q, s);
  return {
    ...base, booked: false, days: a.size?.days || null,
    dates: a.dates.map(d => ({ date: d, label: niceDate(d) })),
  };
}

// Books the crew in for the chosen start date. Checked again under a lock,
// so two customers can't take the same crew on the same day.
async function book(token, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new BookingError('Choose a date.');
  if (!/^[0-9a-f-]{36}$/i.test(String(token || ''))) throw new BookingError('Not found', 404);
  const s = await getSettings();
  if (!s.booking_enabled) throw new BookingError('Online booking is closed. Please call or email us to book.', 409);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('dekker-install-booking'))`);
    const q = await loadQuote('q.booking_token', token, client);
    if (!q || q.status !== 'accepted') throw new BookingError('Not found', 404);
    if (!isOn(q, s)) throw new BookingError('Online booking is closed. Please call or email us to book.', 409);
    if (q.booked_date) throw new BookingError(`This job is already booked for ${niceDate(q.booked_date)}.`, 409);
    const a = await availability(q, s, client);
    if (!a.dates.includes(date)) throw new BookingError('Sorry, that date has just been taken. Please choose another.', 409);

    // The same people every day where possible, then whoever is free.
    const run = runOf(date, a.size.days, a.shut);
    const allDays = a.crew.filter(c => run.every(day => a.freeOn(day).some(f => f.id === c.id)));
    const start = '08:00';
    const endHour = Math.min(23, 8 + Math.ceil(s.hours_per_day));
    const end = `${String(endHour).padStart(2, '0')}:00`;
    const booked = [];
    for (const day of run) {
      const free = a.freeOn(day);
      const team = [...allDays, ...free.filter(f => !allDays.some(x => x.id === f.id))].slice(0, a.size.team);
      for (const person of team) {
        await client.query(
          `INSERT INTO schedules (job_id, user_id, scheduled_date, start_time, end_time, appointment_type, notes)
           VALUES ($1,$2,$3,$4,$5,'operations',$6)`,
          [q.job_id, person.id, day, start, end, `Booked online by the customer (${quoteNo(q)})`]);
        booked.push({ day, user: person.name });
      }
    }
    await client.query('UPDATE quotes SET booked_at = NOW(), booked_date = $1 WHERE id = $2', [date, q.id]);
    await client.query('COMMIT');
    // The job moves to Scheduled, from wherever it was before that, the sale
    // stage included (Kyle, 26/12/2026). By label, so a renamed status still works.
    const flow = require('../utils/jobStatusFlow');
    await (flow.advanceJobStatusByLabel(q.job_id, l => /schedul/.test(l))
      .then(moved => moved || flow.advanceJobStatus(q.job_id, 'scheduled')))
      .catch(err => console.error('[booking] job status not moved:', err.message));
    await logActivity({ type: 'install_booked', entity_type: 'quote', entity_id: q.id,
      message: `${q.customer_name || 'The customer'} booked their installation online for ${niceDate(date)} (${a.size.days} day${a.size.days === 1 ? '' : 's'}, ${[...new Set(booked.map(b => b.user))].join(', ')})` });
    // The customer's confirmation, and the office and salesperson told
    // (services/bookingConfirm.js). Never undoes the booking.
    await require('./bookingConfirm').onBooked(q, date, a.size.days, [...new Set(booked.map(b => b.user))])
      .catch(err => console.error('[booking] booking emails failed:', err.message));
    return { booked: true, booked_date: date, booked_label: niceDate(date), days: a.size.days };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  getSettings, saveSettings, jobSetting, setJobSetting,
  onAccepted, bookingForEmail, bookingSent, onJobComplete, onFinalApproved,
  publicView, book, labourHours, sizeJob, isPublicHoliday, SettingsError, BookingError, DEFAULTS,
  // For services/bookingConfirm.js.
  isWorkingDay, closures, addDays, todayNz, niceDate, quoteNo, loadQuote,
};
