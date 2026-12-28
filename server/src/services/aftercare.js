// Aftercare: what happens once a job is finished (Kyle, 28/12/2026).
//
// When a job is marked Complete it is recorded here (job_aftercare), and:
//
// - Reviews and referrals. Once the job is complete AND every invoice on it is
//   paid, and two days have passed (Settings › Automations), the customer gets
//   one email: thanks, a link to leave a Google review, and their own referral
//   link. Somebody who follows the referral link fills in a short form and it
//   lands in Leads as "Referral from (customer)". Off until an admin turns it
//   on, and it can't be turned on without the Google review link. Skipped for
//   a customer ticked "No reminder emails" or with no email address.
//
// - Gallery. The job's after photos (Post-Install photos) are offered on the
//   Follow-ups page for the website gallery. Nothing goes on the website until
//   somebody presses Publish: they are photos of a customer's home. Publishing
//   copies the photo into the website's media (resized, location data
//   stripped) and the site reads the list from /api/public/website/gallery.
//
// - Heat pump service plans. A finished heat pump install books a service
//   reminder 12 months out. Three weeks before it is due the customer is
//   emailed a link to pick a date that suits (off until an admin turns it on);
//   the office gets a to-do to book it. The plans are made whether or not the
//   email is on, so they are all there when it is.
//
// Only jobs finished after this went in are counted: no email goes to every
// customer the business has ever had.
const crypto = require('crypto');
const pool = require('../db/pool');
const { sendMail } = require('../utils/email');
const { appUrl } = require('../utils/appUrl');
const { logActivity } = require('../utils/activity');
const { OFFICE_RECORDS_EMAIL } = require('../utils/recordsEmail');
const auto = require('./automations');

const jobLabel = j => (j?.external_ref || (j?.job_number != null ? `JB${String(j.job_number).padStart(5, '0')}` : 'Job'));

// ── Heat pump installs ──────────────────────────────────────────────────────

const NOT_AN_INSTALL = /\b(service|servicing|repair|inspect\w*|quote|maintenance|fault|call ?out|warranty)\b/i;
function isHeatPumpInstall(job) {
  const text = `${job?.type || ''} ${String(job?.description || '').replace(/<[^>]+>/g, ' ')}`;
  if (!/heat\s*-?pump/i.test(text)) return false;
  return !NOT_AN_INSTALL.test(String(job?.type || ''));
}

async function planService(job, s, completedAt = new Date()) {
  if (!isHeatPumpInstall(job)) return null;
  const start = auto.nzDate(completedAt);
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + s.service_months);
  const { rows: [plan] } = await pool.query(
    `INSERT INTO service_plans (job_id, customer_id, due_date) VALUES ($1,$2,$3)
     ON CONFLICT (job_id) DO NOTHING RETURNING *`, [job.id, job.customer_id, d.toISOString().slice(0, 10)]);
  if (plan) {
    await logActivity({ type: 'service_planned', entity_type: 'job', entity_id: job.id,
      message: `Heat pump service reminder booked for ${plan.due_date.toISOString?.().slice(0, 10) || plan.due_date}` });
  }
  return plan || null;
}

// Called from jobCompleteNotify whenever a job is marked Complete.
async function onJobComplete(jobId, now = new Date()) {
  const { rows: [job] } = await pool.query('SELECT * FROM jobs WHERE id = $1', [jobId]);
  if (!job) return null;
  await pool.query(
    `INSERT INTO job_aftercare (job_id, completed_at) VALUES ($1, $2) ON CONFLICT (job_id) DO NOTHING`,
    [jobId, now.toISOString()]);
  const s = await auto.getSettings();
  const plan = await planService(job, s, now);
  return { plan };
}

// ── Reviews and referrals ───────────────────────────────────────────────────

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
async function referralCode(customerId) {
  const { rows: [c] } = await pool.query('SELECT referral_code FROM customers WHERE id = $1', [customerId]);
  if (c?.referral_code) return c.referral_code;
  for (let i = 0; i < 5; i += 1) {
    const code = Array.from(crypto.randomBytes(8), b => CODE_CHARS[b % CODE_CHARS.length]).join('');
    try {
      const { rows: [r] } = await pool.query(
        `UPDATE customers SET referral_code = $2 WHERE id = $1 AND referral_code IS NULL RETURNING referral_code`,
        [customerId, code]);
      if (r) return r.referral_code;
      const { rows: [again] } = await pool.query('SELECT referral_code FROM customers WHERE id = $1', [customerId]);
      return again?.referral_code || null;
    } catch (err) {
      if (err.code !== '23505') throw err; // that code is taken: draw another
    }
  }
  return null;
}
const referralLink = code => (appUrl() && code ? `${appUrl()}/refer/${code}` : '');

function reviewEmail({ job, s, code }) {
  const name = auto.firstName(job.contact_name || job.customer_name);
  const what = String(job.type || '').replace(/_/g, ' ').toLowerCase();
  const refer = referralLink(code);
  const subject = 'Thanks from the Dekker Group team';
  const thanks = `Thank you for choosing us${what ? ` for your ${what}` : ''}. We hope you're happy with the work.`;
  const ask = 'If you have a minute, a Google review would mean a lot to a small local team like ours. It helps other people find us, and we read every one.';
  const html = auto.wrap(
    `<p style="margin:0 0 14px;">Hi ${auto.escapeHtml(name)},</p>`
    + `<p style="margin:0 0 14px;">${auto.escapeHtml(thanks)}</p>`
    + `<p style="margin:0 0 14px;">${auto.escapeHtml(ask)}</p>`
    + auto.button(s.google_review_url, 'Leave a Google review', '#16a34a')
    + (s.referral_offer && refer
      ? `<p style="margin:18px 0 8px;">${auto.escapeHtml(s.referral_offer)}</p>${auto.button(refer, 'Your referral link')}`
        + `<p style="margin:0 0 14px;font-size:13px;color:#64748b;">Or copy it: ${auto.escapeHtml(refer)}</p>`
      : '')
    + '<p style="margin:0 0 14px;">If anything isn\'t right, just reply to this email and we\'ll put it right.</p>'
    + '<p style="margin:0;">Thanks again,<br>The Dekker Group team</p>');
  const text = `Hi ${name},\n\n${thanks}\n\n${ask}\n\n${s.google_review_url}\n\n`
    + (s.referral_offer && refer ? `${s.referral_offer}\n\n${refer}\n\n` : '')
    + 'If anything isn\'t right, just reply to this email and we\'ll put it right.\n\nThanks again,\nThe Dekker Group team';
  return { subject, html, text };
}

// Jobs complete with every invoice paid: noted once, as the moment both were true.
async function markPaid() {
  await pool.query(
    `UPDATE job_aftercare a SET paid_at = NOW()
      WHERE a.paid_at IS NULL
        AND EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = a.job_id AND i.status <> 'cancelled')
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = a.job_id AND i.status NOT IN ('paid', 'cancelled'))`);
}

async function runReviewRequests({ now = new Date(), force = false } = {}) {
  await markPaid();
  const s = await auto.getSettings();
  if (!s.review_requests || !s.google_review_url) return [];
  if (!force && !auto.customerHours(now)) return [];
  const { rows } = await pool.query(
    `SELECT a.job_id, j.*, c.name AS customer_name, c.contact_name, c.email, c.no_reminder_emails
       FROM job_aftercare a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN customers c ON c.id = j.customer_id
      WHERE a.review_status IS NULL AND a.paid_at IS NOT NULL
        AND a.paid_at <= $1::timestamptz - make_interval(days => $2)
        AND a.paid_at >= $1::timestamptz - make_interval(days => $2 + 30)`,
    [now.toISOString(), s.review_delay_days]);
  const sent = [];
  for (const job of rows) {
    // One email per customer however many jobs: skip if they've had one in the last 6 months.
    const reason = !job.email ? 'no_email' : (job.no_reminder_emails ? 'opted_out' : null);
    const { rows: [recent] } = reason ? { rows: [] } : await pool.query(
      `SELECT 1 FROM job_aftercare a JOIN jobs j ON j.id = a.job_id
        WHERE j.customer_id = $1 AND a.review_status = 'sent' AND a.review_sent_at > NOW() - INTERVAL '180 days' LIMIT 1`,
      [job.customer_id]);
    const status = reason || (recent ? 'recent' : 'sending');
    const { rows: [claim] } = await pool.query(
      `UPDATE job_aftercare SET review_status = $2::varchar, review_sent_at = CASE WHEN $2::text = 'sending' THEN NOW() END
        WHERE job_id = $1 AND review_status IS NULL RETURNING job_id`, [job.job_id, status]);
    if (!claim || status !== 'sending') continue;
    try {
      const code = job.customer_id ? await referralCode(job.customer_id) : null;
      await sendMail({ to: job.email, replyTo: OFFICE_RECORDS_EMAIL, ...reviewEmail({ job, s, code }) });
      await pool.query(`UPDATE job_aftercare SET review_status = 'sent' WHERE job_id = $1`, [job.job_id]);
      await logActivity({ type: 'review_requested', entity_type: 'job', entity_id: job.job_id,
        message: `Review request and referral link sent to ${job.email}` });
      sent.push({ job_id: job.job_id, to: job.email });
    } catch (err) {
      await pool.query(`UPDATE job_aftercare SET review_status = 'failed' WHERE job_id = $1`, [job.job_id]);
      console.error(`[aftercare] review request for ${jobLabel(job)} failed:`, err.message);
    }
  }
  return sent;
}

class AftercareError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

async function referrer(code) {
  if (!/^[A-Z2-9]{6,16}$/.test(String(code || ''))) return null;
  const { rows: [c] } = await pool.query(
    'SELECT id, name, contact_name FROM customers WHERE referral_code = $1', [code]);
  return c || null;
}

const clip = (v, n) => String(v ?? '').trim().slice(0, n);
async function submitReferral(code, body = {}) {
  const c = await referrer(code);
  if (!c) throw new AftercareError('That referral link isn\'t valid', 404);
  const name = clip(body.name, 200);
  const email = clip(body.email, 200);
  const phone = clip(body.phone, 50);
  if (!name) throw new AftercareError('Please give your name');
  if (!email && !phone) throw new AftercareError('Please give an email address or a phone number so we can get back to you');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AftercareError('That email address doesn\'t look right');
  const who = c.contact_name || c.name;
  const { rows: [lead] } = await pool.query(
    `INSERT INTO leads (name, email, phone, address, service_required, message, source, status, entry_method)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'new','website') RETURNING id`,
    [name, email || null, phone || null, clip(body.address, 500) || null, clip(body.service, 200) || null,
      [`Referred by ${who} (customer).`, clip(body.message, 2000)].filter(Boolean).join('\n\n'),
      `Referral from ${who}`.slice(0, 100)]);
  await auto.raiseTodo({
    description: `New referral from ${who}: ${name}`,
    notes: `${name} came through ${who}'s referral link. It's in Leads. If they go ahead, remember the thank-you for ${who}.`,
  });
  await sendMail({
    to: OFFICE_RECORDS_EMAIL,
    subject: `New referral from ${who}: ${name}`,
    html: auto.wrap(`<p><strong>${auto.escapeHtml(name)}</strong> came through ${auto.escapeHtml(who)}'s referral link. It's in Leads.</p>`),
    text: `${name} came through ${who}'s referral link. It's in Leads.`,
  }).catch(err => console.error('[aftercare] referral office email failed:', err.message));
  return { lead_id: lead.id };
}

// ── Gallery ─────────────────────────────────────────────────────────────────

async function collectGallery() {
  const s = await auto.getSettings();
  if (!s.gallery_candidates) return 0;
  const { rowCount } = await pool.query(
    `INSERT INTO website_gallery (job_id, attachment_id)
     SELECT a.job_id, att.id
       FROM job_aftercare a
       JOIN job_attachments att ON att.job_id = a.job_id
      WHERE a.completed_at > NOW() - INTERVAL '30 days'
        AND att.category = 'post_install' AND att.mime_type LIKE 'image/%'
     ON CONFLICT (attachment_id) DO NOTHING`);
  if (rowCount) {
    await pool.query(
      `UPDATE job_aftercare a SET gallery_added_at = NOW()
        WHERE gallery_added_at IS NULL AND EXISTS (SELECT 1 FROM website_gallery g WHERE g.job_id = a.job_id)`);
  }
  return rowCount;
}

async function listGallery(status = 'pending') {
  const { rows } = await pool.query(
    `SELECT g.id, g.job_id, g.attachment_id, g.media_id, g.status, g.caption, g.created_at, g.decided_at,
            att.filename, j.job_number, j.external_ref, j.type AS job_type, c.name AS customer_name,
            COALESCE(c.address_city, '') AS suburb
       FROM website_gallery g
       LEFT JOIN job_attachments att ON att.id = g.attachment_id
       LEFT JOIN jobs j ON j.id = g.job_id
       LEFT JOIN customers c ON c.id = j.customer_id
      WHERE ($1 = 'all' OR g.status = $1)
      ORDER BY g.created_at DESC LIMIT 200`, [status]);
  return rows.map(r => ({ ...r, job_label: jobLabel(r), media_url: r.media_id ? `/api/public/website/media/${r.media_id}` : null }));
}

async function publishGallery(id, { caption, userId }) {
  const { rows: [g] } = await pool.query(
    `SELECT g.*, att.storage_key, att.data_base64, att.filename, j.type AS job_type
       FROM website_gallery g
       LEFT JOIN job_attachments att ON att.id = g.attachment_id
       LEFT JOIN jobs j ON j.id = g.job_id WHERE g.id = $1`, [id]);
  if (!g) throw new AftercareError('Not found', 404);
  let mediaId = g.media_id;
  if (!mediaId) {
    if (!g.attachment_id) throw new AftercareError('The photo has been deleted from the job');
    const buffer = await require('./fileStore').readAttachmentBuffer(g);
    const row = await require('./websiteMedia').store({ buffer, filename: g.filename || 'project', userId });
    mediaId = row.id;
  }
  const text = caption === undefined ? (g.caption || String(g.job_type || '').replace(/_/g, ' ')) : clip(caption, 200);
  const { rows: [out] } = await pool.query(
    `UPDATE website_gallery SET status = 'published', media_id = $2, caption = $3, decided_at = NOW(), decided_by = $4
      WHERE id = $1 RETURNING *`, [id, mediaId, text || null, userId || null]);
  return { ...out, media_url: `/api/public/website/media/${mediaId}` };
}

async function hideGallery(id, userId) {
  const { rows: [out] } = await pool.query(
    `UPDATE website_gallery SET status = 'hidden', decided_at = NOW(), decided_by = $2 WHERE id = $1 RETURNING *`,
    [id, userId || null]);
  if (!out) throw new AftercareError('Not found', 404);
  return out;
}

// What the website reads. No names or addresses: a caption and the photo.
async function publicGallery(limit = 60) {
  const { rows } = await pool.query(
    `SELECT g.id, g.media_id, g.caption, g.decided_at, j.type AS job_type
       FROM website_gallery g LEFT JOIN jobs j ON j.id = g.job_id
      WHERE g.status = 'published' AND g.media_id IS NOT NULL
      ORDER BY g.decided_at DESC NULLS LAST LIMIT $1`, [limit]);
  return rows.map(r => ({
    id: r.id, caption: r.caption || '', category: String(r.job_type || '').replace(/_/g, ' '),
    image: `/api/public/website/media/${r.media_id}`, published_at: r.decided_at,
  }));
}

// ── Service reminders ───────────────────────────────────────────────────────

const ymd = d => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const longDate = s => new Date(`${s}T00:00:00Z`).toLocaleDateString('en-NZ', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

// Ten weekdays to choose from, starting the week before it's due (never sooner
// than the day after tomorrow).
function serviceDates(dueYmd, today) {
  let d = auto.addDays(dueYmd, -7);
  const earliest = auto.addDays(today, 2);
  if (d < earliest) d = earliest;
  const out = [];
  while (out.length < 10) {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d);
    d = auto.addDays(d, 1);
  }
  return out;
}

const pickLink = plan => (appUrl() ? `${appUrl()}/service/${plan.token}` : '');

function serviceEmail(plan) {
  const name = auto.firstName(plan.contact_name || plan.customer_name);
  const link = pickLink(plan);
  const subject = 'Your heat pump is due for its annual service';
  const lines = [
    `It's nearly a year since we installed your heat pump${plan.site_address ? ` at ${plan.site_address}` : ''}, so it's due for its annual service around ${longDate(ymd(plan.due_date))}.`,
    'A yearly service keeps it running efficiently, keeps the air clean and helps protect the warranty: we clean the filters and coils, check the refrigerant and drainage, and make sure everything is working as it should.',
    'Pick a day that suits you with the button below and we\'ll confirm the time.',
  ];
  const html = auto.wrap(
    `<p style="margin:0 0 14px;">Hi ${auto.escapeHtml(name)},</p>`
    + lines.map(l => `<p style="margin:0 0 14px;">${auto.escapeHtml(l)}</p>`).join('')
    + (link ? auto.button(link, 'Pick a date') : '')
    + '<p style="margin:0 0 14px;">If none of the days suit, just reply to this email.</p>'
    + '<p style="margin:0;">Thanks,<br>The Dekker Group team</p>');
  const text = `Hi ${name},\n\n${lines.join('\n\n')}\n\n${link}\n\nIf none of the days suit, just reply to this email.\n\nThanks,\nThe Dekker Group team`;
  return { subject, html, text };
}

const PLAN_SQL = `
  SELECT p.*, j.job_number, j.external_ref, COALESCE(s.address, j.site_address) AS site_address,
         c.name AS customer_name, c.contact_name, c.email, c.phone, c.mobile, c.no_reminder_emails
    FROM service_plans p
    JOIN jobs j ON j.id = p.job_id
    LEFT JOIN customer_sites s ON s.id = j.site_id
    LEFT JOIN customers c ON c.id = COALESCE(p.customer_id, j.customer_id)`;

async function runServiceReminders({ now = new Date(), force = false } = {}) {
  const s = await auto.getSettings();
  if (!s.service_reminders) return [];
  if (!force && !auto.customerHours(now)) return [];
  const today = auto.nzDate(now);
  const { rows } = await pool.query(
    `${PLAN_SQL} WHERE p.status = 'scheduled' AND p.due_date <= $1::date AND p.due_date >= $2::date`,
    [auto.addDays(today, s.service_notice_days), auto.addDays(today, -30)]);
  const sent = [];
  for (const plan of rows) {
    if (!plan.email || plan.no_reminder_emails) continue;
    const { rows: [claim] } = await pool.query(
      `UPDATE service_plans SET status = 'emailed', emailed_at = NOW() WHERE id = $1 AND status = 'scheduled' RETURNING id`,
      [plan.id]);
    if (!claim) continue;
    try {
      await sendMail({ to: plan.email, replyTo: OFFICE_RECORDS_EMAIL, ...serviceEmail(plan) });
      await logActivity({ type: 'service_reminder_sent', entity_type: 'job', entity_id: plan.job_id,
        message: `Heat pump service reminder sent to ${plan.email}` });
      sent.push({ plan_id: plan.id, to: plan.email });
    } catch (err) {
      await pool.query(`UPDATE service_plans SET status = 'scheduled', emailed_at = NULL WHERE id = $1`, [plan.id]);
      console.error('[aftercare] service reminder failed:', err.message);
    }
  }
  return sent;
}

async function planByToken(token) {
  if (!/^[0-9a-f-]{36}$/i.test(String(token || ''))) return null;
  const { rows: [p] } = await pool.query(`${PLAN_SQL} WHERE p.token = $1`, [token]);
  return p || null;
}

async function publicPlan(token, now = new Date()) {
  const p = await planByToken(token);
  if (!p || p.status === 'cancelled') throw new AftercareError('This link is no longer active', 404);
  return {
    first_name: auto.firstName(p.contact_name || p.customer_name),
    due_date: ymd(p.due_date),
    status: p.status,
    picked_date: p.picked_date ? ymd(p.picked_date) : null,
    dates: ['picked', 'booked'].includes(p.status) ? [] : serviceDates(ymd(p.due_date), auto.nzDate(now)),
  };
}

async function pickServiceDate(token, { date, note } = {}, now = new Date()) {
  const p = await planByToken(token);
  if (!p || p.status === 'cancelled') throw new AftercareError('This link is no longer active', 404);
  if (p.status === 'booked') throw new AftercareError('Your service is already booked. Reply to our email if you need to change it.', 409);
  const choices = serviceDates(ymd(p.due_date), auto.nzDate(now));
  if (!choices.includes(date)) throw new AftercareError('Please pick one of the dates shown');
  const extra = clip(note, 1000);
  await pool.query(
    `UPDATE service_plans SET status = 'picked', picked_date = $2, picked_at = NOW(), note = $3 WHERE id = $1`,
    [p.id, date, extra || null]);
  const label = jobLabel(p);
  await auto.raiseTodo({
    description: `Book the heat pump service for ${p.customer_name || 'the customer'} on ${longDate(date)}`,
    notes: `They picked this date from the 12-month service reminder (install ${label}).`
      + `${extra ? `\n\nTheir note: ${extra}` : ''}\n\nBook it, then mark the plan Booked in Follow-ups › Service plans.`,
    jobId: p.job_id,
  });
  await sendMail({
    to: OFFICE_RECORDS_EMAIL,
    subject: `Heat pump service: ${p.customer_name || 'customer'} picked ${longDate(date)}`,
    html: auto.wrap(`<p><strong>${auto.escapeHtml(p.customer_name || 'The customer')}</strong> picked <strong>${auto.escapeHtml(longDate(date))}</strong> for their annual heat pump service (install ${auto.escapeHtml(label)}).</p>`
      + (extra ? `<p>Their note: ${auto.escapeHtml(extra)}</p>` : '') + '<p>There\'s a to-do to book it.</p>'),
    text: `${p.customer_name || 'The customer'} picked ${longDate(date)} for their annual heat pump service (install ${label}).${extra ? `\n\nTheir note: ${extra}` : ''}`,
  }).catch(err => console.error('[aftercare] service pick office email failed:', err.message));
  if (p.email) {
    const name = auto.firstName(p.contact_name || p.customer_name);
    await sendMail({
      to: p.email, replyTo: OFFICE_RECORDS_EMAIL,
      subject: 'Thanks, we\'ve got your service date',
      html: auto.wrap(`<p>Hi ${auto.escapeHtml(name)},</p><p>Thanks for picking <strong>${auto.escapeHtml(longDate(date))}</strong> for your heat pump service. We'll be in touch to confirm the time.</p><p>Thanks,<br>The Dekker Group team</p>`),
      text: `Hi ${name},\n\nThanks for picking ${longDate(date)} for your heat pump service. We'll be in touch to confirm the time.\n\nThanks,\nThe Dekker Group team`,
    }).catch(err => console.error('[aftercare] service pick confirmation failed:', err.message));
  }
  return { picked_date: date };
}

async function listPlans(filter = 'open') {
  const where = filter === 'all' ? 'TRUE' : `p.status IN ('scheduled', 'emailed', 'picked')`;
  const { rows } = await pool.query(`${PLAN_SQL} WHERE ${where} ORDER BY p.due_date LIMIT 300`);
  return rows.map(p => ({
    id: p.id, job_id: p.job_id, job_label: jobLabel(p), customer_name: p.customer_name,
    site_address: p.site_address, due_date: ymd(p.due_date), status: p.status,
    emailed_at: p.emailed_at, picked_date: p.picked_date ? ymd(p.picked_date) : null, note: p.note,
    has_email: !!p.email,
  }));
}

async function updatePlan(id, { status, due_date } = {}) {
  if (status && !['scheduled', 'booked', 'cancelled'].includes(status)) throw new AftercareError('Unknown status');
  if (due_date && !/^\d{4}-\d{2}-\d{2}$/.test(due_date)) throw new AftercareError('Invalid date');
  const { rows: [p] } = await pool.query(
    `UPDATE service_plans SET status = COALESCE($2, status), due_date = COALESCE($3::date, due_date),
            emailed_at = CASE WHEN $2 = 'scheduled' THEN NULL ELSE emailed_at END
      WHERE id = $1 RETURNING id`, [id, status || null, due_date || null]);
  if (!p) throw new AftercareError('Not found', 404);
  return (await listPlans('all')).find(x => x.id === id);
}

async function runAftercare({ now = new Date() } = {}) {
  const out = {};
  out.gallery = await collectGallery().catch(e => { console.error('[aftercare] gallery:', e.message); return 0; });
  out.reviews = await runReviewRequests({ now }).catch(e => { console.error('[aftercare] reviews:', e.message); return []; });
  out.service = await runServiceReminders({ now }).catch(e => { console.error('[aftercare] service:', e.message); return []; });
  return out;
}

module.exports = {
  isHeatPumpInstall, onJobComplete, planService, referralCode, reviewEmail, runReviewRequests, markPaid,
  referrer, submitReferral, collectGallery, listGallery, publishGallery, hideGallery, publicGallery,
  serviceDates, serviceEmail, runServiceReminders, publicPlan, pickServiceDate, listPlans, updatePlan,
  runAftercare, AftercareError,
};
