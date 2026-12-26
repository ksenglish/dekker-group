// Scanned supplier bills to Xero by themselves (Kyle, 26/12/2026).
//
// Approve used to be the only way a bill reached Xero (services/xeroBills.js).
// Now a scanned bill goes by itself when both:
//   - it's on a job, and
//   - its saved lines add up to the total printed on the document.
// Anything else waits in Reports › Costs as before, and a bill whose lines
// don't add up is flagged there for the office, with a suggested fix
// (e.g. RNL Limited, $22,950 in the app against $1,601.03 on the PDF).
//
// Only bills scanned since this was switched on: the backlog is the office's
// to approve, as it always was. Off with settings key supplier_bill_auto_send
// { enabled: false }. Failures (no Xero, no supplier) are kept on the bill and
// retried at most every six hours; Approve still works as before.
const pool = require('../db/pool');
const xeroBills = require('./xeroBills');

const EVERY = 10 * 60 * 1000;
const RETRY_HOURS = 6;
const GST = 0.15;

const num = v => {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
};
const money = n => `$${Math.abs(n).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function settings() {
  const { rows } = await pool.query(`SELECT value FROM settings WHERE key = 'supplier_bill_auto_send'`);
  const v = rows[0]?.value || {};
  return { enabled: v.enabled !== false, since: v.since || null };
}

// Near enough: GST rounded per line against a total rounded once.
const close = (a, b) => Math.abs(Math.abs(a) - Math.abs(b)) <= Math.max(0.10, Math.abs(b) * 0.002);

/**
 * Do the lines add up to the document's total? Returns
 * { check: 'matched' | 'mismatch' | 'no_total' | 'no_lines', lines_ex, total_ex, note }.
 * Lines are compared the way they go to Xero, ex or incl GST as they were read.
 */
function compare({ items, gstTreatment, documentTotal, totalInclGst }) {
  const sum = items.reduce((t, i) => t + (num(i.quantity) ?? 1) * (num(i.unit_price) ?? 0), 0);
  if (!items.length) return { check: 'no_lines', note: 'No lines were saved for this document.' };
  const inclusive = gstTreatment === 'inclusive';
  const linesEx = inclusive ? sum / (1 + GST) : sum;
  const linesIncl = inclusive ? sum : sum * (1 + GST);
  const incl = num(totalInclGst);
  const doc = num(documentTotal);
  if (incl == null && doc == null) {
    return { check: 'no_total', lines_ex: linesEx, note: "The document's total wasn't read, so the lines can't be checked against it." };
  }
  const matched = incl != null ? close(linesIncl, incl) : (close(linesEx, doc) || close(linesIncl, doc));
  const totalEx = incl != null ? incl / (1 + GST) : doc;
  if (matched) return { check: 'matched', lines_ex: linesEx, total_ex: totalEx };
  return {
    check: 'mismatch', lines_ex: linesEx, total_ex: totalEx,
    note: suggestFix({ items, inclusive, linesEx, totalEx, incl, doc }),
  };
}

// A likely cause, worked out from the numbers: what a person would try first.
function suggestFix({ items, inclusive, linesEx, totalEx, incl, doc }) {
  const shown = incl != null ? `${money(incl)} incl. GST` : `${money(doc)}`;
  const head = `The lines come to ${money(linesEx)} + GST, but the document's total is ${shown}.`;
  if (!(Math.abs(totalEx) > 0)) return head;
  const ratio = Math.abs(linesEx / totalEx);
  const lineEx = i => ((num(i.quantity) ?? 1) * (num(i.unit_price) ?? 0)) / (inclusive ? 1 + GST : 1);
  const target = Math.abs(totalEx);

  // One line read with a length (or a pack count) as its quantity.
  for (const i of items) {
    const q = num(i.quantity) ?? 1;
    if (q <= 1) continue;
    const without = Math.abs(linesEx - lineEx(i) + lineEx(i) / q);
    if (close(without, target)) {
      return `${head} Suggested fix: "${String(i.description).slice(0, 80)}" has a quantity of ${q}. If that's a length or a pack size read as the quantity, a quantity of 1 makes it add up.`;
    }
  }
  // One line too many, e.g. a line read twice or a subtotal read as a line.
  for (const i of items) {
    if (close(Math.abs(linesEx - lineEx(i)), target)) {
      return `${head} Suggested fix: without "${String(i.description).slice(0, 80)}" (${money(lineEx(i))}) it adds up. It may be read twice, or be a subtotal read as a line.`;
    }
  }
  for (const k of [10, 100, 1000]) {
    if (Math.abs(ratio - k) / k < 0.01) return `${head} Suggested fix: the lines are ${k} times too high, so a decimal point was likely missed on a price.`;
    if (Math.abs(ratio - 1 / k) * k < 0.01) return `${head} Suggested fix: the lines are ${k} times too low, so a price was likely read with an extra decimal place.`;
  }
  if (Math.abs(ratio - (1 + GST)) < 0.01) return `${head} Suggested fix: the prices look GST-inclusive but were read as exclusive. Switch the document to GST inclusive.`;
  if (Math.abs(ratio - 1 / (1 + GST)) < 0.01) return `${head} Suggested fix: the prices look GST-exclusive but were read as inclusive. Switch the document to GST exclusive.`;
  if (linesEx < totalEx) return `${head} ${money(totalEx - linesEx)} + GST is missing: a line may not have been read (freight and delivery are left off by the scan).`;
  return `${head} The lines are ${money(linesEx - totalEx)} + GST over: check the quantities and prices against the document.`;
}

// Checks one bill and stores the result on it. Returns the compare result.
async function checkBill(scanId) {
  const { rows: [scan] } = await pool.query(
    `SELECT id, parsed_items, gst_treatment, document_total, total_incl_gst FROM job_cost_scans WHERE id = $1`, [scanId]);
  if (!scan) return null;
  // The lines as they'd go to Xero: the same ones xeroBills sends.
  const { rows: costRows } = await pool.query(
    `SELECT description, quantity, unit_price FROM job_costs WHERE scan_id = $1`, [scanId]);
  const parsed = (Array.isArray(scan.parsed_items) ? scan.parsed_items : [])
    .filter(i => i && String(i.description || '').trim() && num(i.unit_price) !== null);
  const items = parsed.length ? parsed
    : costRows.filter(c => String(c.description || '').trim())
      .map(c => ({ description: c.description, quantity: num(c.quantity) ?? 1, unit_price: Number(c.unit_price || 0) / 100 }));
  const result = compare({
    items, gstTreatment: scan.gst_treatment, documentTotal: scan.document_total, totalInclGst: scan.total_incl_gst,
  });
  await pool.query(
    `UPDATE job_cost_scans SET total_check = $2, total_check_note = $3, total_checked_at = NOW() WHERE id = $1`,
    [scanId, result.check, result.note || null]);
  return result;
}

// Sends one bill if it qualifies. Returns what happened.
async function trySend(scanId) {
  const cfg = await settings();
  if (!cfg.enabled) return { sent: false, why: 'off' };
  const { rows: [scan] } = await pool.query(
    `SELECT id, job_id, document_type, xero_bill_id, created_at, auto_send_tried_at FROM job_cost_scans WHERE id = $1`, [scanId]);
  if (!scan) return { sent: false, why: 'not found' };
  if (!scan.job_id) return { sent: false, why: 'not on a job' };
  if (scan.xero_bill_id) return { sent: false, why: 'already in Xero' };
  if (!['invoice', 'credit_note'].includes(scan.document_type)) return { sent: false, why: 'not a bill' };
  if (cfg.since && new Date(scan.created_at) < new Date(cfg.since)) return { sent: false, why: 'scanned before this was on' };
  const check = await checkBill(scanId);
  if (check?.check !== 'matched') return { sent: false, why: check?.check || 'unchecked' };
  try {
    const done = await xeroBills.send(scanId, null);
    await pool.query(
      `UPDATE job_cost_scans SET auto_sent_at = NOW(), auto_send_tried_at = NOW(), auto_send_error = NULL WHERE id = $1`, [scanId]);
    return { sent: true, ...done };
  } catch (err) {
    const message = err instanceof xeroBills.BillError ? err.message : (err.message || 'Xero refused it');
    await pool.query(
      `UPDATE job_cost_scans SET auto_send_tried_at = NOW(), auto_send_error = $2 WHERE id = $1`,
      [scanId, String(message).slice(0, 500)]);
    return { sent: false, why: 'failed', error: message };
  }
}

// After a bill is saved or its lines change: in the background, never in the way.
function kick(scanId) {
  if (!scanId) return;
  setTimeout(() => trySend(scanId).catch(err => console.error('[bills] auto-send failed:', err.message)), 2000).unref?.();
}

// Every ten minutes: bills on a job, not in Xero, scanned since it was on.
async function sweep() {
  const cfg = await settings();
  if (!cfg.enabled) return { checked: 0 };
  const { rows } = await pool.query(
    `SELECT id FROM job_cost_scans
      WHERE job_id IS NOT NULL AND xero_bill_id IS NULL
        AND document_type IN ('invoice', 'credit_note')
        AND ($1::timestamptz IS NULL OR created_at >= $1)
        AND created_at > NOW() - INTERVAL '60 days'
        AND (auto_send_tried_at IS NULL OR auto_send_tried_at < NOW() - make_interval(hours => $2))
      ORDER BY created_at LIMIT 50`, [cfg.since, RETRY_HOURS]);
  let sent = 0;
  for (const { id } of rows) if ((await trySend(id)).sent) sent++;
  return { checked: rows.length, sent };
}

function startBillAutoSend() {
  const run = () => sweep().catch(err => console.error('[bills] sweep failed:', err.message));
  setTimeout(run, 4 * 60 * 1000).unref();
  setInterval(run, EVERY).unref();
}

module.exports = { compare, suggestFix, checkBill, trySend, kick, sweep, startBillAutoSend };
