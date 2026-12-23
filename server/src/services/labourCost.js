// An hour's cost from an hour's pay.
//
// The hourly cost used on jobs (users.cost_rate) is the straight wage
// (users.pay_rate) plus the on-costs that go with employing somebody:
// KiwiSaver, the ACC levy, holiday pay and the like. Those are taken as one
// company-wide percentage, an admin setting, rather than worked out per
// person. Migration 157 explains the columns.
const pool = require('../db/pool');

const KEY = 'labour_on_cost_percent';
const DEFAULT_PERCENT = 15;

async function onCostPercent(db = pool) {
  try {
    const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [KEY]);
    const n = Number(rows[0]?.value);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_PERCENT;
  } catch {
    return DEFAULT_PERCENT;
  }
}

const costFromPay = (pay, percent) => Math.round(pay * (1 + percent / 100) * 100) / 100;

// Saves a new percentage and brings every worked-out hourly cost in line.
async function setOnCostPercent(percent) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
      [KEY, JSON.stringify(percent)]);
    const { rowCount } = await client.query(
      `UPDATE users SET cost_rate = ROUND(pay_rate * (1 + $1::numeric / 100), 2), updated_at = NOW()
        WHERE pay_rate IS NOT NULL`, [percent]);
    await client.query('COMMIT');
    return { percent, updated: rowCount };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { onCostPercent, setOnCostPercent, costFromPay, DEFAULT_PERCENT };
