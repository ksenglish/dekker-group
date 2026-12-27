// The Fence calculator's emails, and the version customers use online
// (Kyle, 28/12/2026).
//
// Signed in (mounted at /api/fence-calculator):
//   POST /email                 a salesperson sends the drawing and price to the customer
//   GET/PUT /online-settings    turning the online calculator on, and who hears about bookings
//
// Public (mounted at /api/public/fence, rate-limited with the rest of /api/public):
//   GET  /config                the price list the calculator needs, sell prices only
//   POST /email                 "Send to my email"
//   POST /book                  "Book a pre-inspection": a lead, with the estimate and drawing
//
// The price in an email or booking is the figure the calculator showed, from
// the same Price List; the office's quote after the pre-inspection is the
// price. Nothing here takes a free-text message from the public into an email
// to someone else: a customer can only send our own estimate to themselves.
const express = require('express');
const pool = require('../db/pool');
const { authenticate, requireRole } = require('../middleware/auth');
const { sendMail } = require('../utils/email');

const SALES_EMAIL = 'sales@dekkergroup.co.nz';
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clip = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);
const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;
const money = cents => (Number(cents) / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function getSetting(key) {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key = $1', [key]);
  return rows[0]?.value || null;
}
async function onlineSettings() {
  const v = await getSetting('fence_online') || {};
  return {
    enabled: v.enabled === true,
    notifyEmail: typeof v.notifyEmail === 'string' && EMAIL_RE.test(v.notifyEmail) ? v.notifyEmail : SALES_EMAIL,
    showPrices: v.showPrices !== false,
  };
}

// What the calculator showed, cleaned up: a title, a price, and label/value
// rows, all short plain text.
function readEstimate(body) {
  const e = body?.estimate || {};
  const rows = (Array.isArray(e.rows) ? e.rows : []).slice(0, 30)
    .map(r => ({ label: clip(r?.label, 60), value: clip(r?.value, 300) }))
    .filter(r => r.label && r.value);
  const total = Math.round(Number(e.totalIncGst));
  return {
    title: clip(e.title, 200) || 'Fence estimate',
    totalIncGst: Number.isFinite(total) && total >= 0 && total < 1e10 ? total : null,
    rows,
    picks: e.picks && typeof e.picks === 'object' && !Array.isArray(e.picks) ? e.picks : {},
  };
}
// The drawing, a PNG the browser drew: kept under 4MB.
function readDrawing(body) {
  const d = body?.drawing;
  if (typeof d !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(d) || d.length > 4 * 1024 * 1024) return null;
  return d;
}
const pngAttachment = (dataUrl, filename = 'fence-drawing.png') => (dataUrl
  ? [{ filename, content: Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'), contentType: 'image/png' }]
  : []);

function estimateHtml({ greeting, intro, est, showPrice = true, footer }) {
  const rows = est.rows.map(r => `<tr><td style="padding:6px 12px;color:#64748b;white-space:nowrap;vertical-align:top;">${esc(r.label)}</td><td style="padding:6px 12px;">${esc(r.value)}</td></tr>`).join('');
  return `
  <div style="font-family:Arial,sans-serif;max-width:600px;color:#0f172a;">
    <p>${esc(greeting)}</p>
    <p>${esc(intro)}</p>
    <h2 style="margin:18px 0 4px;font-size:18px;">${esc(est.title)}</h2>
    ${showPrice && est.totalIncGst != null ? `<p style="margin:0 0 12px;font-size:22px;font-weight:bold;">$${money(est.totalIncGst)} <span style="font-size:13px;font-weight:normal;color:#64748b;">incl. GST</span></p>` : ''}
    ${rows ? `<table style="border-collapse:collapse;background:#f8fafc;border-radius:8px;width:100%;font-size:14px;">${rows}</table>` : ''}
    <p style="font-size:13px;color:#64748b;margin-top:16px;">The technical drawing is attached.${showPrice ? ' This is an estimate: the price is confirmed once we have seen the site.' : ''}</p>
    ${footer ? `<p style="font-size:14px;">${footer}</p>` : ''}
    <p style="font-size:14px;">Dekker Group</p>
  </div>`;
}

async function saveEstimate(f) {
  const { rows: [r] } = await pool.query(
    `INSERT INTO fence_estimates (source, kind, lead_id, job_id, name, email, phone, address, title, total_inc_gst,
       summary, picks, drawing_base64, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [f.source, f.kind, f.leadId || null, f.jobId || null, f.name || null, f.email || null, f.phone || null,
      f.address || null, f.est.title, f.est.totalIncGst, JSON.stringify(f.est.rows), JSON.stringify(f.est.picks),
      f.drawing || null, f.userId || null]);
  return r.id;
}

// ── Signed in ───────────────────────────────────────────────────────────────
const staff = express.Router();
staff.use(authenticate);

staff.post('/email', async (req, res) => {
  const to = clip(req.body?.to, 255);
  if (!to || !EMAIL_RE.test(to)) return res.status(400).json({ error: 'Enter the email address to send it to' });
  const est = readEstimate(req.body);
  const drawing = readDrawing(req.body);
  const name = clip(req.body?.name, 120);
  const jobId = /^[0-9a-f-]{36}$/i.test(req.body?.jobId || '') ? req.body.jobId : null;
  try {
    await sendMail({
      to,
      subject: `Your fence: ${est.title}`,
      html: estimateHtml({
        greeting: name ? `Hi ${name.split(' ')[0]},` : 'Hi,',
        intro: 'Here is the fence we went through together: the drawing is attached, and what it comes to is below.',
        est,
      }),
      attachments: pngAttachment(drawing),
      replyTo: req.user?.email || undefined,
    });
    await saveEstimate({ source: 'presenter', kind: 'email', jobId, name, email: to, est, drawing, userId: req.user?.id });
    res.json({ ok: true });
  } catch (e) {
    res.status(502).json({ error: /not configured/i.test(e.message) ? e.message : 'The email could not be sent' });
  }
});

staff.get('/online-settings', requireRole('admin', 'office'), async (req, res) => {
  try { res.json(await onlineSettings()); } catch { res.status(500).json({ error: 'Server error' }); }
});
staff.put('/online-settings', requireRole('admin'), async (req, res) => {
  const b = req.body || {};
  const notifyEmail = clip(b.notifyEmail, 255);
  if (notifyEmail && !EMAIL_RE.test(notifyEmail)) return res.status(400).json({ error: 'That email address does not look right' });
  const value = { enabled: b.enabled === true, notifyEmail: notifyEmail || null, showPrices: b.showPrices !== false };
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('fence_online', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`, [JSON.stringify(value)]);
    res.json(await onlineSettings());
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── Public ──────────────────────────────────────────────────────────────────
const open = express.Router();

// Everything the calculator needs and nothing it doesn't: no cost prices, no
// supplier, and only the products the fence specification or the Urban Group
// ranges use.
function stripCosts(v) {
  if (Array.isArray(v)) return v.map(stripCosts);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (!/^cost/i.test(k)) out[k] = stripCosts(x);
    return out;
  }
  return v;
}
function productIdsIn(v, set = new Set()) {
  if (Array.isArray(v)) v.forEach(x => productIdsIn(x, set));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (/productid$/i.test(k) && typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)) set.add(x);
      else productIdsIn(x, set);
    }
  }
  return set;
}

async function requireOnline(req, res, next) {
  try {
    const s = await onlineSettings();
    if (!s.enabled) return res.status(404).json({ error: 'The online fence calculator is not switched on' });
    req.fenceOnline = s;
    next();
  } catch { res.status(500).json({ error: 'Server error' }); }
}

// The staff trial (Kyle, 28/12/2026): the same page, opened from the Sales
// Presenter by someone signed in, whether or not it is switched on for the
// public, so it can be tried before customers see it. Bookings and emails go
// through as they would for a customer, marked as a trial: the lead's source,
// the email subjects and the saved estimate all say so.
async function trialMode(req, res, next) {
  try {
    req.fenceOnline = await onlineSettings();
    req.fenceTrial = true;
    next();
  } catch { res.status(500).json({ error: 'Server error' }); }
}
const trialTag = (req, s) => (req.fenceTrial ? `[Trial] ${s}` : s);
const sourceOf = req => (req.fenceTrial ? 'trial' : 'online');

async function config(req, res) {
  try {
    const spec = await getSetting('paling_fence_spec') || {};
    const ids = [...productIdsIn(spec)];
    const { rows: products } = await pool.query(
      `SELECT id, name, description, unit_price, subcategory_1, subcategory_2, subcategory_3
         FROM products
        WHERE is_active = true AND (id = ANY($1::uuid[])
           OR CONCAT_WS(' ', subcategory_1, subcategory_2, name, description) ILIKE '%urban group%')`, [ids]);
    const maps = await getSetting('google_maps') || {};
    const themes = await pool.query(`SELECT logo_base64 FROM document_themes WHERE is_default = true LIMIT 1`).catch(() => ({ rows: [] }));
    res.json({
      spec: stripCosts(spec),
      products: req.fenceOnline.showPrices ? products : products.map(p => ({ ...p, unit_price: 0 })),
      showPrices: req.fenceOnline.showPrices,
      googleMapsKey: typeof maps.apiKey === 'string' && maps.apiKey ? maps.apiKey : null,
      logo: themes.rows[0]?.logo_base64 || null,
      ...(req.fenceTrial ? { trial: true, publicOn: !!req.fenceOnline.enabled } : {}),
    });
  } catch (e) {
    console.error('fence config', e.message);
    res.status(500).json({ error: 'Server error' });
  }
}

// A field no person fills in: only a form-filling robot does.
const robot = b => typeof b?.website === 'string' && b.website.trim() !== '';

async function emailMe(req, res) {
  if (robot(req.body)) return res.json({ ok: true });
  const to = clip(req.body?.email, 255);
  if (!to || !EMAIL_RE.test(to)) return res.status(400).json({ error: 'Enter your email address' });
  const est = readEstimate(req.body);
  const drawing = readDrawing(req.body);
  const name = clip(req.body?.name, 120);
  try {
    await sendMail({
      to,
      subject: trialTag(req, `Your fence estimate: ${est.title}`),
      html: estimateHtml({
        greeting: name ? `Hi ${name.split(' ')[0]},` : 'Hi,',
        intro: 'Thanks for building your fence with us. Here it is, with the technical drawing attached.',
        est, showPrice: req.fenceOnline.showPrices,
        footer: 'When you are ready, book a free pre-inspection from the calculator and we will come and measure up.',
      }),
      attachments: pngAttachment(drawing),
    });
    await saveEstimate({ source: sourceOf(req), kind: 'email', name, email: to, est, drawing, userId: req.user?.id });
    res.json({ ok: true });
  } catch (e) {
    console.error('fence email', e.message);
    res.status(502).json({ error: 'The email could not be sent. Please try again later.' });
  }
}

async function book(req, res) {
  if (robot(req.body)) return res.status(201).json({ ok: true });
  const b = req.body || {};
  const name = clip(b.name, 255);
  const email = clip(b.email, 255);
  const phone = clip(b.phone, 50);
  const address = clip(b.address, 1000);
  if (!name) return res.status(400).json({ error: 'Enter your name' });
  if (!email && !phone) return res.status(400).json({ error: 'Enter an email address or a phone number' });
  if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: 'That email address does not look right' });
  if (!address) return res.status(400).json({ error: 'Enter the address the fence is going at' });
  const est = readEstimate(b);
  const drawing = readDrawing(b);
  const when = clip(b.preferredTime, 200);
  const message = [
    req.fenceTrial ? `TRIAL: booked by ${req.user?.name || 'staff'} trying the online fence calculator, not a customer.` : `Pre-inspection booked from the online fence calculator.`,
    `${est.title}${est.totalIncGst != null ? `: $${money(est.totalIncGst)} incl. GST (the customer's estimate)` : ''}`,
    ...est.rows.map(r => `${r.label}: ${r.value}`),
    when ? `Best time: ${when}` : null,
  ].filter(Boolean).join('\n');
  try {
    const { rows: [lead] } = await pool.query(
      `INSERT INTO leads (name, email, phone, address, service_required, message, source, entry_method)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'website') RETURNING id`,
      [name, email, phone, address, clip(trialTag(req, `Fence pre-inspection: ${est.title}`), 255), message.slice(0, 5000),
        req.fenceTrial ? 'Online fence calculator (trial)' : 'Online fence calculator']);
    const estimateId = await saveEstimate({ source: sourceOf(req), kind: 'booking', userId: req.user?.id, leadId: lead.id, name, email, phone, address, est, drawing });
    const office = req.fenceOnline.notifyEmail;
    const officeRows = { ...est, rows: [{ label: 'Name', value: name }, { label: 'Phone', value: phone || '-' },
      { label: 'Email', value: email || '-' }, { label: 'Address', value: address }, ...(when ? [{ label: 'Best time', value: when }] : []), ...est.rows] };
    sendMail({
      to: office,
      subject: trialTag(req, `Fence pre-inspection booked — ${name}`),
      html: estimateHtml({ greeting: 'New pre-inspection booking from the online fence calculator.',
        intro: 'It is in New Leads in the app. What the customer built:', est: officeRows }),
      attachments: pngAttachment(drawing),
      replyTo: email || undefined,
    }).catch(e => console.error('fence booking office email', e.message));
    if (email) {
      sendMail({
        to: email,
        subject: trialTag(req, 'Your fence pre-inspection request'),
        html: estimateHtml({ greeting: `Hi ${name.split(' ')[0]},`,
          intro: 'Thanks, we have your pre-inspection request and will be in touch to confirm a time. Here is the fence you built:',
          est, showPrice: req.fenceOnline.showPrices }),
        attachments: pngAttachment(drawing),
      }).catch(e => console.error('fence booking customer email', e.message));
    }
    res.status(201).json({ ok: true, id: estimateId });
  } catch (e) {
    console.error('fence booking', e.message);
    res.status(500).json({ error: 'The booking could not be made. Please call us instead.' });
  }
}

open.get('/config', requireOnline, config);
open.post('/email', requireOnline, emailMe);
open.post('/book', requireOnline, book);
staff.get('/trial/config', trialMode, config);
staff.post('/trial/email', trialMode, emailMe);
staff.post('/trial/book', trialMode, book);

module.exports = { staff, open };
