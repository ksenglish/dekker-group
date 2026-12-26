// Card payments on the customer's online invoice, through Stripe Checkout
// (Kyle, 27/12/2026: "the only thing ... we're missing now to move completely
// from Tradify is a connection with Stripe").
//
// The customer presses Pay by card on /i/<token>, which opens a page hosted by
// Stripe for the amount owing plus the card surcharge. Stripe then calls the
// webhook (routes/stripe.js), and the payment is recorded on the invoice; once
// it's paid in full the invoice is marked paid and approved in Xero, the same
// as marking it paid by hand.
//
// Ready to connect, not connected: the keys are read from the server's
// environment (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET), never stored in the
// database or the code, and until both are set nothing is offered.
//
// Talks to Stripe's REST API directly (form-encoded, as Stripe's API takes),
// so there is no SDK to keep up to date.
const crypto = require('crypto');
const pool = require('../db/pool');
const invoiceDoc = require('./invoiceDocument');
const { logActivity } = require('../utils/activity');
const { appUrl } = require('../utils/appUrl');

const KEY = 'card_payments';
const DEFAULTS = { enabled: true, surcharge: true, surcharge_percent: null, surcharge_fixed: 0 };
const API = 'https://api.stripe.com/v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class CardError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

// Swappable in tests, so nothing reaches Stripe.
const http = { fetch: (...a) => fetch(...a) };

function keys() {
  return {
    secret: String(process.env.STRIPE_SECRET_KEY || '').trim(),
    webhook: String(process.env.STRIPE_WEBHOOK_SECRET || '').trim(),
  };
}

async function getSettings() {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key = $1', [KEY]);
  return { ...DEFAULTS, ...(rows[0]?.value || {}) };
}

async function saveSettings(change = {}) {
  const now = await getSettings();
  const next = { ...now };
  if ('enabled' in change) next.enabled = change.enabled === true;
  if ('surcharge' in change) next.surcharge = change.surcharge === true;
  if ('surcharge_percent' in change) {
    const v = change.surcharge_percent;
    if (v === null || v === '') next.surcharge_percent = null;
    else {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 10) throw new CardError('The surcharge has to be between 0 and 10%.');
      next.surcharge_percent = Math.round(n * 100) / 100;
    }
  }
  if ('surcharge_fixed' in change) {
    const n = Number(change.surcharge_fixed || 0);
    if (!Number.isFinite(n) || n < 0 || n > 20) throw new CardError('The fixed part of the surcharge has to be between $0 and $20.');
    next.surcharge_fixed = Math.round(n * 100) / 100;
  }
  await pool.query(
    `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2`,
    [KEY, JSON.stringify(next)]);
  return next;
}

/** The surcharge on paying this much by card, in cents. */
function surchargeFor(cents, s) {
  if (!s.surcharge) return 0;
  return Math.round(cents * (Number(s.surcharge_percent) || 0) / 100 + (Number(s.surcharge_fixed) || 0) * 100);
}

/** What the settings page shows: connected or not, and why not. */
async function status() {
  const s = await getSettings();
  const k = keys();
  const missing = [!k.secret && 'STRIPE_SECRET_KEY', !k.webhook && 'STRIPE_WEBHOOK_SECRET'].filter(Boolean);
  const needsRate = s.surcharge && !(Number(s.surcharge_percent) > 0) && !(Number(s.surcharge_fixed) > 0);
  return {
    ...s,
    connected: missing.length === 0,
    missing,
    mode: k.secret.startsWith('sk_live_') || k.secret.startsWith('rk_live_') ? 'live'
      : k.secret ? 'test' : null,
    needs_rate: needsRate,
    offered: missing.length === 0 && s.enabled && !needsRate,
  };
}

/**
 * Whether this invoice can be paid by card now, and what it comes to. null
 * when it can't: not connected, switched off, no surcharge rate set while the
 * surcharge is on, or nothing owing.
 */
async function offerFor(inv) {
  const st = await status();
  if (!st.offered || !inv) return null;
  if (['draft', 'paid', 'cancelled'].includes(inv.status)) return null;
  const owing = Math.max(0, (Number(inv.total) || 0) - (Number(inv.amount_paid) || 0));
  if (owing < 100) return null; // Stripe's minimum is about a dollar
  const surcharge = surchargeFor(owing, st);
  return {
    owing, surcharge, total: owing + surcharge,
    surcharge_percent: st.surcharge ? Number(st.surcharge_percent) || 0 : 0,
    surcharge_fixed: st.surcharge ? Number(st.surcharge_fixed) || 0 : 0,
  };
}

const form = obj => {
  const out = new URLSearchParams();
  const walk = (prefix, v) => {
    if (v === undefined || v === null) return;
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(prefix ? `${prefix}[${k}]` : k, x);
    } else out.append(prefix, String(v));
  };
  walk('', obj);
  return out;
};

async function stripe(path, body) {
  const { secret } = keys();
  if (!secret) throw new CardError('Card payments are not connected yet.', 503);
  const res = await http.fetch(`${API}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: form(body).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new CardError(data?.error?.message || `Stripe said no (${res.status})`, 502);
  return data;
}

/** A Stripe-hosted checkout for what's owing on the invoice behind this link. */
async function startCheckout(token) {
  if (!UUID.test(String(token || ''))) throw new CardError('Invoice not found', 404);
  const { rows: [row] } = await pool.query(
    `SELECT id FROM invoices WHERE public_token = $1 AND status <> 'draft'`, [token]);
  const found = row ? await invoiceDoc.current(row.id) : null;
  if (!found) throw new CardError('Invoice not found', 404);
  const { inv } = found;
  const offer = await offerFor(inv);
  if (!offer) throw new CardError('This invoice can\'t be paid by card online. Please use the payment details on it.', 409);
  const number = invoiceDoc.invoiceNumber(inv);
  const back = `${appUrl()}/i/${token}`;
  const lines = [{
    price_data: { currency: 'nzd', unit_amount: offer.owing, product_data: { name: `${inv.is_deposit ? 'Deposit invoice' : 'Invoice'} ${number}` } },
    quantity: 1,
  }];
  if (offer.surcharge > 0) {
    const pct = offer.surcharge_percent ? `${offer.surcharge_percent}%` : '';
    const fixed = offer.surcharge_fixed ? `$${offer.surcharge_fixed.toFixed(2)}` : '';
    lines.push({
      price_data: { currency: 'nzd', unit_amount: offer.surcharge, product_data: { name: `Card surcharge (${[pct, fixed].filter(Boolean).join(' + ')})` } },
      quantity: 1,
    });
  }
  const meta = { invoice_id: inv.id, invoice_number: number, amount_cents: offer.owing, surcharge_cents: offer.surcharge };
  const session = await stripe('/checkout/sessions', {
    mode: 'payment',
    line_items: Object.fromEntries(lines.map((l, i) => [i, l])),
    success_url: `${back}?paid=1`,
    cancel_url: back,
    client_reference_id: inv.id,
    customer_email: inv.customer_email || undefined,
    metadata: meta,
    payment_intent_data: { description: `${number} ${inv.customer_name || ''}`.trim(), metadata: meta },
  });
  await logActivity({ type: 'invoice_card_checkout', entity_type: 'invoice', entity_id: inv.id,
    message: `${number}: the customer opened Pay by card for $${(offer.total / 100).toFixed(2)}` }).catch(() => {});
  return { url: session.url, id: session.id };
}

/**
 * Stripe's signature on a webhook: "t=<time>,v1=<hmac>[,v1=...]", the HMAC
 * being SHA-256 of "<time>.<raw body>" with the webhook's signing secret.
 * Older than five minutes is refused, so a captured request can't be replayed.
 */
function verifySignature(raw, header, secret, now = Date.now(), toleranceSec = 300) {
  if (!secret || !header || !raw) return false;
  const parts = String(header).split(',').map(x => x.split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!Number.isFinite(t) || !sigs.length) return false;
  if (Math.abs(now / 1000 - t) > toleranceSec) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${Buffer.isBuffer(raw) ? raw.toString('utf8') : raw}`).digest('hex');
  return sigs.some(s => s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)));
}

/** A paid checkout: the payment on the invoice, once, and the invoice settled if that pays it. */
async function recordCheckout(session) {
  if (session?.payment_status !== 'paid') return { skipped: 'not paid yet' };
  const invoiceId = session.metadata?.invoice_id || session.client_reference_id;
  if (!UUID.test(String(invoiceId || ''))) return { skipped: 'not one of our invoices' };
  const { rows: [inv] } = await pool.query('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
  if (!inv) return { skipped: 'invoice gone' };
  const surcharge = Number(session.metadata?.surcharge_cents) || 0;
  // What went to the invoice: what Stripe took, less the surcharge.
  const amount = Math.max(0, (Number(session.amount_total) || 0) - surcharge);
  const { rows: [payment] } = await pool.query(
    `INSERT INTO invoice_payments (invoice_id, amount, method, reference, paid_at, stripe_session_id, surcharge_cents)
     VALUES ($1, $2, 'credit_card', $3, CURRENT_DATE, $4, $5)
     ON CONFLICT (stripe_session_id) WHERE stripe_session_id IS NOT NULL DO NOTHING
     RETURNING *`,
    [inv.id, amount, `Stripe ${session.payment_intent || session.id}`.slice(0, 255), session.id, surcharge]);
  if (!payment) return { skipped: 'already recorded' };
  const number = invoiceDoc.invoiceNumber(inv);
  await logActivity({ type: 'invoice_card_paid', entity_type: 'invoice', entity_id: inv.id,
    message: `${number}: $${(amount / 100).toFixed(2)} paid by card through Stripe${surcharge ? ` (plus $${(surcharge / 100).toFixed(2)} card surcharge)` : ''}` }).catch(() => {});
  const { rows: [{ paid }] } = await pool.query(
    'SELECT COALESCE(SUM(amount), 0)::bigint AS paid FROM invoice_payments WHERE invoice_id = $1', [inv.id]);
  let settled = false;
  if (Number(paid) >= Number(inv.total) && inv.status !== 'paid') {
    // The same as marking it paid by hand: the copy frozen as it was, paid,
    // the job finished (not for a deposit), and approved in Xero.
    const found = await invoiceDoc.current(inv.id);
    if (found) await invoiceDoc.freeze(found.inv, found.items).catch(() => {});
    await require('../routes/invoices').settleInvoice(inv);
    await require('./invoiceXeroStatus').approveInXero(inv.id).catch(() => {});
    settled = true;
  }
  return { recorded: true, amount, surcharge, settled };
}

async function handleEvent(event) {
  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event?.type)) {
    return recordCheckout(event.data?.object);
  }
  return { skipped: `ignored ${event?.type}` };
}

module.exports = {
  getSettings, saveSettings, status, offerFor, surchargeFor, startCheckout,
  verifySignature, handleEvent, recordCheckout, keys, CardError, http, DEFAULTS,
};
