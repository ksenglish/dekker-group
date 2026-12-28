// Overdue invoice chaser and the weekly cash view (Kyle, 28/12/2026).
//
// Chasing: an invoice still owing 3, 14 and 30 days after its due date (the
// days are set in Settings › Automations) gets a polite reminder, with the
// online invoice and, when card payments are on, its Pay by card button. Off
// until an admin turns it on. Once per invoice per step, claimed before it is
// sent, on a weekday between 9am and 5pm New Zealand time. Skipped: drafts,
// paid or cancelled invoices, anything under a dollar owing, an invoice the
// office has paused (Follow-ups › Cash), and a customer with no email address.
// A step missed (the switch was off, or it was a weekend) is not sent late on
// top of a later one: only the latest step reached goes.
//
// Cash view: deposits not yet paid, money owed by how overdue it is, and what
// falls due in the next seven days. On the Follow-ups page, and emailed to the
// office at 7am on Mondays.
const pool = require('../db/pool');
const { sendMail } = require('../utils/email');
const { logActivity } = require('../utils/activity');
const { appUrl } = require('../utils/appUrl');
const { OFFICE_RECORDS_EMAIL } = require('../utils/recordsEmail');
const invoiceDoc = require('./invoiceDocument');
const auto = require('./automations');

const WEEKLY_KEY = 'weekly_cash_email_last';

const OWING_SQL = `
  SELECT i.id, i.invoice_number, i.xero_invoice_number, i.status, i.total, i.due_date, i.is_deposit,
         i.public_token, i.chase_paused, i.job_id, i.customer_id, i.created_at, i.delivery_status,
         j.job_number, j.external_ref,
         c.name AS customer_name, c.contact_name AS customer_contact_name, c.email AS customer_email,
         COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0)::bigint AS amount_paid,
         (SELECT MAX(ch.stage) FROM invoice_chases ch WHERE ch.invoice_id = i.id AND ch.status = 'sent') AS last_chase,
         (SELECT MAX(ch.sent_at) FROM invoice_chases ch WHERE ch.invoice_id = i.id AND ch.status = 'sent') AS last_chased_at
    FROM invoices i
    LEFT JOIN jobs j ON j.id = i.job_id
    LEFT JOIN customers c ON c.id = i.customer_id
   WHERE i.status IN ('sent', 'overdue')`;

const owingOf = inv => Math.max(0, Number(inv.total || 0) - Number(inv.amount_paid || 0));
const daysBetween = (fromYmd, toYmd) =>
  Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 86400000);
const ymd = d => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

async function owingInvoices() {
  const { rows } = await pool.query(OWING_SQL);
  return rows.filter(r => owingOf(r) >= 100).map(r => ({ ...r, owing: owingOf(r), number: invoiceDoc.invoiceNumber(r) }));
}

// ── Chasing ─────────────────────────────────────────────────────────────────

// The latest step reached and not yet sent, or null.
function stepFor(inv, steps, today) {
  if (!inv.due_date) return null;
  const late = daysBetween(ymd(inv.due_date), today);
  const reached = [...steps].sort((a, b) => a - b).filter(d => late >= d);
  const step = reached[reached.length - 1];
  if (step == null) return null;
  if (inv.last_chase != null && inv.last_chase >= step) return null;
  return step;
}

function chaseEmail(inv, { step, steps, cardOffer }) {
  const link = appUrl() && inv.public_token ? `${appUrl()}/i/${inv.public_token}` : '';
  const name = auto.firstName(inv.customer_contact_name || inv.customer_name);
  const due = new Date(`${ymd(inv.due_date)}T00:00:00Z`).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const last = step === Math.max(...steps);
  const first = step === Math.min(...steps);
  const subject = first
    ? `A friendly reminder: invoice ${inv.number}`
    : `Invoice ${inv.number} is now ${step} days overdue`;
  const lines = [
    first
      ? `Just a friendly reminder that invoice ${inv.number} for ${auto.money(inv.owing)} was due on ${due}. If it's already on its way, thank you, and please ignore this email.`
      : `Our records show invoice ${inv.number} for ${auto.money(inv.owing)}, due on ${due}, is still unpaid. If you've paid it in the last few days, thank you, and please ignore this email.`,
    cardOffer
      ? 'You can see the invoice and pay by card online with the button below, or pay by bank transfer using the details on the invoice.'
      : 'You can see the invoice online with the button below; the bank details for payment are on it.',
    last
      ? 'If something about the invoice isn\'t right, or you\'d like to arrange to pay it off over time, please reply and let us know so we can sort it out together.'
      : 'If there\'s a problem with the invoice, just reply to this email and we\'ll sort it out.',
  ];
  const html = auto.wrap(
    `<p style="margin:0 0 14px;">Hi ${auto.escapeHtml(name)},</p>`
    + lines.map(l => `<p style="margin:0 0 14px;">${auto.escapeHtml(l)}</p>`).join('')
    + (link ? auto.button(link, cardOffer ? 'View and pay by card' : 'View the invoice') : '')
    + '<p style="margin:0;">Thanks,<br>The Dekker Group team</p>');
  const text = `Hi ${name},\n\n${lines.join('\n\n')}\n\n${link ? `${link}\n\n` : ''}Thanks,\nThe Dekker Group team`;
  return { subject, html, text };
}

async function runInvoiceChaser({ now = new Date(), force = false } = {}) {
  const s = await auto.getSettings();
  if (!s.invoice_chaser) return [];
  if (!force && !auto.customerHours(now)) return [];
  const today = auto.nzDate(now);
  const stripe = require('./stripePayments');
  const sent = [];
  for (const inv of await owingInvoices()) {
    if (inv.chase_paused || !inv.customer_email) continue;
    const step = stepFor(inv, s.chase_days, today);
    if (step == null) continue;
    const { rows: [claim] } = await pool.query(
      `INSERT INTO invoice_chases (invoice_id, stage, to_email) VALUES ($1,$2,$3)
       ON CONFLICT (invoice_id, stage) DO NOTHING RETURNING id`, [inv.id, step, inv.customer_email]);
    if (!claim) continue;
    try {
      const cardOffer = await stripe.offerFor(inv).catch(() => null);
      const mail = chaseEmail(inv, { step, steps: s.chase_days, cardOffer });
      await sendMail({ to: inv.customer_email, replyTo: OFFICE_RECORDS_EMAIL, ...mail });
      await pool.query(`UPDATE invoice_chases SET status = 'sent', sent_at = NOW() WHERE id = $1`, [claim.id]);
      await logActivity({ type: 'invoice_chased', entity_type: 'invoice', entity_id: inv.id,
        message: `Reminder sent to ${inv.customer_email}: ${step} days overdue, ${auto.money(inv.owing)} owing` });
      sent.push({ invoice_id: inv.id, step, to: inv.customer_email });
    } catch (err) {
      await pool.query(`UPDATE invoice_chases SET status = 'failed' WHERE id = $1`, [claim.id]);
      console.error(`[chaser] reminder for ${inv.number} failed:`, err.message);
    }
  }
  return sent;
}

async function setPaused(invoiceId, paused) {
  const { rows: [r] } = await pool.query(
    'UPDATE invoices SET chase_paused = $2 WHERE id = $1 RETURNING id, chase_paused', [invoiceId, !!paused]);
  return r || null;
}

// ── The cash view ───────────────────────────────────────────────────────────

const BUCKETS = [
  { key: 'not_due', label: 'Not due yet' },
  { key: 'd1_30', label: '1 to 30 days overdue' },
  { key: 'd31_60', label: '31 to 60 days overdue' },
  { key: 'd60', label: 'Over 60 days overdue' },
];

function bucketOf(late) {
  if (late <= 0) return 'not_due';
  if (late <= 30) return 'd1_30';
  if (late <= 60) return 'd31_60';
  return 'd60';
}

async function cashView({ now = new Date() } = {}) {
  const today = auto.nzDate(now);
  const weekEnd = auto.addDays(today, 7);
  const list = (await owingInvoices()).map(inv => {
    const late = inv.due_date ? daysBetween(ymd(inv.due_date), today) : 0;
    return {
      id: inv.id, number: inv.number, customer_name: inv.customer_name, job_id: inv.job_id,
      is_deposit: inv.is_deposit, total: Number(inv.total), owing: inv.owing,
      due_date: inv.due_date ? ymd(inv.due_date) : null, days_overdue: Math.max(0, late),
      bucket: bucketOf(late), chase_paused: inv.chase_paused, last_chase: inv.last_chase,
      last_chased_at: inv.last_chased_at, has_email: !!inv.customer_email,
    };
  });
  const sum = xs => xs.reduce((a, x) => a + x.owing, 0);
  const deposits = list.filter(i => i.is_deposit);
  const others = list.filter(i => !i.is_deposit);
  const dueThisWeek = list.filter(i => i.due_date && i.due_date >= today && i.due_date <= weekEnd);
  const { rows: [paid] } = await pool.query(
    `SELECT COALESCE(SUM(amount), 0)::bigint AS cents FROM invoice_payments
      WHERE paid_at >= ($1::date - 7)`, [today]).catch(() => ({ rows: [{ cents: 0 }] }));
  return {
    as_at: today,
    deposits_due: { count: deposits.length, total: sum(deposits), invoices: deposits },
    owed: {
      count: others.length,
      total: sum(others),
      buckets: BUCKETS.map(b => {
        const xs = others.filter(i => i.bucket === b.key);
        return { ...b, count: xs.length, total: sum(xs) };
      }),
      invoices: others.sort((a, b) => b.days_overdue - a.days_overdue),
    },
    due_this_week: { count: dueThisWeek.length, total: sum(dueThisWeek) },
    paid_last_7_days: Number(paid.cents) || 0,
  };
}

function weeklyEmail(v) {
  const rows = [
    ['Deposits waiting to be paid', v.deposits_due.count, v.deposits_due.total],
    ...v.owed.buckets.map(b => [b.label, b.count, b.total]),
    ['Falling due in the next 7 days', v.due_this_week.count, v.due_this_week.total],
  ];
  const table = `<table style="border-collapse:collapse;width:100%;margin:8px 0 16px;">${rows.map(([l, n, t]) =>
    `<tr><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">${auto.escapeHtml(l)}</td>`
    + `<td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;">${n}</td>`
    + `<td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${auto.money(t)}</td></tr>`).join('')}</table>`;
  const worst = v.owed.invoices.filter(i => i.days_overdue > 0).slice(0, 8);
  const list = worst.length
    ? `<p style="margin:0 0 6px;font-weight:700;">Most overdue</p><ul style="margin:0 0 16px;padding-left:18px;">${worst.map(i =>
      `<li>${auto.escapeHtml(i.number)} — ${auto.escapeHtml(i.customer_name || '')}: ${auto.money(i.owing)}, ${i.days_overdue} days</li>`).join('')}</ul>`
    : '';
  const link = appUrl() ? `${appUrl()}/follow-ups?tab=cash` : '';
  const subject = `Cash this week: ${auto.money(v.owed.total + v.deposits_due.total)} owed`;
  const html = auto.wrap(
    `<p style="margin:0 0 10px;">Money owed as at ${auto.escapeHtml(v.as_at)}. `
    + `${auto.money(v.paid_last_7_days)} came in over the last 7 days.</p>${table}${list}`
    + (link ? auto.button(link, 'Open the cash view') : ''));
  const text = `${subject}\n\n${rows.map(([l, n, t]) => `${l}: ${n}, ${auto.money(t)}`).join('\n')}`
    + `\n\nPaid in the last 7 days: ${auto.money(v.paid_last_7_days)}${link ? `\n\n${link}` : ''}`;
  return { subject, html, text };
}

// Mondays from 7am, once a week.
async function runWeeklyCash({ now = new Date(), force = false } = {}) {
  const s = await auto.getSettings();
  if (!s.weekly_cash_email) return null;
  const today = auto.nzDate(now);
  if (!force && (auto.nzWeekday(now) !== 'Mon' || auto.nzHour(now) < 7)) return null;
  const { rows: [claim] } = await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, to_jsonb($2::text), NOW())
     ON CONFLICT (key) DO UPDATE SET value = to_jsonb($2::text), updated_at = NOW()
       WHERE settings.value IS DISTINCT FROM to_jsonb($2::text)
     RETURNING key`, [WEEKLY_KEY, today]);
  if (!claim) return null;
  const mail = weeklyEmail(await cashView({ now }));
  try {
    await sendMail({ to: OFFICE_RECORDS_EMAIL, ...mail });
    return { sent: OFFICE_RECORDS_EMAIL, subject: mail.subject };
  } catch (err) {
    console.error('[cash] weekly email failed:', err.message);
    return null;
  }
}

module.exports = {
  runInvoiceChaser, chaseEmail, stepFor, setPaused, cashView, weeklyEmail, runWeeklyCash, owingInvoices,
};
