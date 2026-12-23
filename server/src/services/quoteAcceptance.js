// What happens when a customer accepts a quote online (Kyle, 23/12/2026).
// Two switches in Settings › Integrations, both off until an admin turns
// them on, so nothing reaches a customer before then:
//
//   1. Deposit invoice: an invoice for a share of the quote (the deposit
//      percentage) is made on the job and emailed to the customer. The job's
//      later invoices take it off (services/invoiceDocument.js).
//   2. Pick your installation date: the customer is sent a link to choose
//      their start date. The dates offered are the working days, after the
//      lead time, when enough of the crew who do that kind of job are free
//      to fit the quote's labour hours. Choosing one books the crew into the
//      diary.
//
// When both are on, it's one email: the deposit invoice, with the link in it.
//
// The crew: everyone active tagged in Users with the job's type (users.trades).
// Free: nothing in the diary for them that day. Weekends and the business
// closures in Settings are never offered.
//
// The labour: the quote's lines charged by the hour (the product's unit is
// hours, or it's in a Labour category), summed. A quote with none is taken
// as one full day for the crew.
//
// Each step is tried once per quote, and a failure is logged and never stops
// the quote being accepted.
const crypto = require('crypto');
const pool = require('../db/pool');
const { sendMail } = require('../utils/email');
const { appUrl } = require('../utils/appUrl');
const { logActivity } = require('../utils/activity');

const SETTING_KEY = 'quote_acceptance';
const DEFAULTS = {
  deposit_enabled: false,
  deposit_percent: null,   // Kyle to say; required before switching on
  deposit_due_days: 7,
  booking_enabled: false,
  lead_days: null,         // Kyle to say; required before switching on
  window_days: 42,         // how far past the lead time dates are offered
  crew_per_job: 2,         // most of the crew booked onto one job at once
  hours_per_day: 8,
};
const MAX_JOB_DAYS = 15;
const MAX_OFFERED = 20;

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
    deposit_enabled: v.deposit_enabled === true,
    booking_enabled: v.booking_enabled === true,
  };
}

// What isn't given is kept. A switch can't go on without the figure it needs.
async function saveSettings(change = {}) {
  const next = { ...(await getSettings()) };
  const checks = {
    deposit_percent: [numIn(change.deposit_percent, 0, 100), 'The deposit is a percentage above 0, up to 100.'],
    deposit_due_days: [intIn(change.deposit_due_days, 0, 90), 'The deposit is due in 0 to 90 days.'],
    lead_days: [intIn(change.lead_days, 0, 180), 'The lead time is 0 to 180 days.'],
    window_days: [intIn(change.window_days, 7, 365), 'Dates are offered over 7 to 365 days.'],
    crew_per_job: [intIn(change.crew_per_job, 1, 20), 'The crew per job is 1 to 20 people.'],
    hours_per_day: [numIn(change.hours_per_day, 0, 24), 'A working day is up to 24 hours.'],
  };
  for (const [key, [value, msg]] of Object.entries(checks)) {
    if (!(key in change)) continue;
    if (value === undefined) throw new SettingsError(msg);
    if (value === null && !['deposit_percent', 'lead_days'].includes(key)) throw new SettingsError(msg);
    next[key] = value;
  }
  if ('deposit_enabled' in change) next.deposit_enabled = change.deposit_enabled === true;
  if ('booking_enabled' in change) next.booking_enabled = change.booking_enabled === true;
  if (next.deposit_enabled && next.deposit_percent == null) {
    throw new SettingsError('Set the deposit percentage before switching deposit invoices on.');
  }
  if (next.booking_enabled && next.lead_days == null) {
    throw new SettingsError('Set the lead time before switching the booking link on.');
  }
  await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [SETTING_KEY, JSON.stringify(next)]);
  return getSettings();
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
const isWorkingDay = (ymd, shut) => weekday(ymd) !== 0 && weekday(ymd) !== 6
  && !shut.some(c => ymd >= c.from && ymd <= c.to);

const niceDate = ymd => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-NZ',
  { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// ── The job ──────────────────────────────────────────────────────────────────

async function loadQuote(where, value, db = pool) {
  const { rows: [q] } = await db.query(
    `SELECT q.id, q.quote_number, q.job_id, q.customer_id, q.status, q.subtotal, q.gst, q.total,
            q.deposit_invoice_id, q.booking_token, q.booking_sent_at, q.booked_at,
            to_char(q.booked_date, 'YYYY-MM-DD') AS booked_date, q.theme_id,
            c.name AS customer_name, c.email AS customer_email,
            j.type AS job_type, j.job_number, j.status AS job_status
       FROM quotes q
       LEFT JOIN customers c ON c.id = q.customer_id
       LEFT JOIN jobs j ON j.id = q.job_id
      WHERE ${where} = $1`, [value]);
  return q || null;
}
const quoteNo = q => (q.quote_number ? `QT-${String(q.quote_number).padStart(4, '0')}` : `Q-${String(q.id).slice(0, 8).toUpperCase()}`);

// Hours of labour on the quote: lines charged by the hour.
const HOURS_UNIT = /^\s*(h|hr|hrs|hour|hours|man\s*hours?)\s*$/i;
async function labourHours(quoteId, db = pool) {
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
function sizeJob(hours, crewSize, s) {
  const team = Math.max(1, Math.min(s.crew_per_job, crewSize));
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
  const size = sizeJob(await labourHours(q.id, db), crew.length, s);
  const first = addDays(todayNz(), s.lead_days ?? 0);
  const last = addDays(first, s.window_days);
  const shut = await closures(db);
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

// ── On acceptance ────────────────────────────────────────────────────────────

const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function makeDepositInvoice(q, s) {
  const pct = Number(s.deposit_percent);
  const amount = Math.round(Number(q.subtotal) * pct / 100);
  if (!(amount > 0)) throw new Error('quote total is nothing, so no deposit');
  const due = addDays(todayNz(), s.deposit_due_days ?? 7);
  const line = { description: `Deposit (${pct}%) on quote ${quoteNo(q)}`, quantity: 1, unit_price: amount, product_id: null };
  const gst = Math.round(amount * 0.15);
  const { rows: [inv] } = await pool.query(
    `INSERT INTO invoices (job_id, quote_id, customer_id, status, subtotal, gst, total, due_date, theme_id,
                           is_deposit, line_items_snapshot)
     VALUES ($1,$2,$3,'draft',$4,$5,$6,$7,$8,TRUE,$9) RETURNING id`,
    [q.job_id, q.id, q.customer_id, amount, gst, amount + gst, due, q.theme_id || null, JSON.stringify([line])]);
  // Claimed so a second run never makes two.
  const { rowCount } = await pool.query(
    'UPDATE quotes SET deposit_invoice_id = $1 WHERE id = $2 AND deposit_invoice_id IS NULL', [inv.id, q.id]);
  if (!rowCount) { await pool.query('DELETE FROM invoices WHERE id = $1', [inv.id]); return null; }
  return inv.id;
}

function bookingHtml(url, s) {
  return `<p><strong>Pick your installation date:</strong> choose the start date that suits you from the days our team is free${s.lead_days ? ` (from ${s.lead_days} days out, so your materials have time to arrive)` : ''}.</p>
<p><a href="${esc(url)}">Choose your installation date</a></p>`;
}

async function onAccepted(quoteId) {
  const s = await getSettings();
  if (!s.deposit_enabled && !s.booking_enabled) return { skipped: 'both switched off' };
  const q = await loadQuote('q.id', quoteId);
  if (!q || q.status !== 'accepted') return { skipped: 'not accepted' };
  const done = {};

  // The booking link, where it can be offered.
  let bookingUrl = '';
  if (s.booking_enabled && !q.booking_token && q.job_id && appUrl()) {
    const token = crypto.randomUUID();
    const { rowCount } = await pool.query(
      'UPDATE quotes SET booking_token = $1 WHERE id = $2 AND booking_token IS NULL', [token, q.id]);
    if (rowCount) bookingUrl = `${appUrl()}/book/${token}`;
  } else if (s.booking_enabled && !q.job_id) {
    done.booking = 'not offered: the quote is not on a job';
  } else if (s.booking_enabled && !appUrl()) {
    done.booking = "not offered: the app's address (CLIENT_URL) is not set";
  }

  if (s.deposit_enabled && !q.deposit_invoice_id && q.customer_email) {
    const invoiceId = await makeDepositInvoice(q, s);
    if (invoiceId) {
      // Required here, not at the top: the controller requires this file.
      const { emailInvoice } = require('../controllers/invoiceController');
      await emailInvoice(invoiceId, {
        intro: `Thanks for accepting quote ${esc(quoteNo(q))}. To lock in your job, here is the deposit.`,
        extraHtml: bookingUrl ? bookingHtml(bookingUrl, s) : '',
      });
      done.deposit = invoiceId;
      if (bookingUrl) done.booking = 'sent with the deposit invoice';
    }
  } else if (s.deposit_enabled && !q.customer_email) {
    done.deposit = 'not sent: the customer has no email address';
  }

  // The link on its own, when it didn't go with a deposit invoice.
  if (bookingUrl && !done.booking) {
    if (!q.customer_email) {
      done.booking = 'not sent: the customer has no email address';
    } else {
      const first = String(q.customer_name || '').trim().split(/\s+/)[0] || 'there';
      await sendMail({
        to: q.customer_email,
        subject: `Pick your installation date (${quoteNo(q)})`,
        html: `<p>Hi ${esc(first)},</p><p>Thanks for accepting quote ${esc(quoteNo(q))}.</p>${bookingHtml(bookingUrl, s)}
<p>If none of the dates suit, just reply to this email.</p><p>Kind regards,<br>The Dekker Group team</p>`,
      });
      done.booking = 'sent';
    }
  }
  if (bookingUrl && /^sent/.test(done.booking || '')) {
    await pool.query('UPDATE quotes SET booking_sent_at = NOW() WHERE id = $1', [q.id]);
    await logActivity({ type: 'booking_link_sent', entity_type: 'quote', entity_id: q.id,
      message: `Installation booking link emailed to ${q.customer_email}` });
  }
  return done;
}

// ── The customer's booking page ──────────────────────────────────────────────

async function publicView(token) {
  if (!/^[0-9a-f-]{36}$/i.test(String(token || ''))) throw new BookingError('Not found', 404);
  const q = await loadQuote('q.booking_token', token);
  if (!q || q.status !== 'accepted') throw new BookingError('Not found', 404);
  const base = { quote: quoteNo(q), customer: String(q.customer_name || '').split(/\s+/)[0] || '', job_type: q.job_type };
  if (q.booked_date) return { ...base, booked: true, booked_date: q.booked_date, booked_label: niceDate(q.booked_date) };
  const s = await getSettings();
  if (!s.booking_enabled) return { ...base, closed: true, dates: [] };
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
    await client.query(
      `UPDATE jobs SET status = 'scheduled', updated_at = NOW() WHERE id = $1 AND status IN ('new','quoted')`, [q.job_id]);
    await client.query('COMMIT');
    await logActivity({ type: 'install_booked', entity_type: 'quote', entity_id: q.id,
      message: `${q.customer_name || 'The customer'} booked their installation online for ${niceDate(date)} (${a.size.days} day${a.size.days === 1 ? '' : 's'}, ${[...new Set(booked.map(b => b.user))].join(', ')})` });
    return { booked: true, booked_date: date, booked_label: niceDate(date), days: a.size.days };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  getSettings, saveSettings, onAccepted, publicView, book, labourHours, sizeJob,
  SettingsError, BookingError, DEFAULTS,
};
