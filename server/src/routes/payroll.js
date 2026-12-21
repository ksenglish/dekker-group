// Payroll: the week's hours for each person, and the Export to Smartly file.
// Admin and office: this is the office's job, done by whoever runs the pay.
// The pay summary, with pay rates, is admin only (further down).
const express = require('express');
const router = express.Router();
const pool = require('../db/pool');
const { authenticate, requireRole } = require('../middleware/auth');
const { weekHours, smartlyLines } = require('../services/smartlyExport');

router.use(authenticate, requireRole('admin', 'office'));

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function period(req, res) {
  const { from, to } = req.query;
  if (!DATE.test(from || '') || !DATE.test(to || '') || from > to) {
    res.status(400).json({ error: 'Give a from and to date, YYYY-MM-DD' });
    return null;
  }
  return { from, to };
}

router.get('/week', async (req, res) => {
  const p = period(req, res); if (!p) return;
  try {
    res.json(await weekHours(p.from, p.to));
  } catch (err) {
    console.error('[payroll] week failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/code/:userId', async (req, res) => {
  const raw = req.body?.code;
  const code = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  // Smartly's employee IDs are letters and digits, five at most.
  if (code && !/^[A-Za-z0-9]{1,5}$/.test(code)) {
    return res.status(400).json({ error: 'A Smartly code is up to 5 letters and numbers' });
  }
  try {
    const { rows: [u] } = await pool.query(
      'UPDATE users SET smartly_employee_code = $1, updated_at = NOW() WHERE id = $2 RETURNING id, smartly_employee_code',
      [code, req.params.userId]);
    if (!u) return res.status(404).json({ error: 'No such person' });
    res.json(u);
  } catch (err) {
    console.error('[payroll] code failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Only the people ticked on the screen go in.
router.get('/smartly.csv', async (req, res) => {
  const p = period(req, res); if (!p) return;
  const ids = String(req.query.users || '').split(',').filter(Boolean);
  if (!ids.length) return res.status(400).json({ error: 'Tick at least one person' });
  try {
    const chosen = (await weekHours(p.from, p.to)).filter(x => ids.includes(x.user_id));
    const missing = chosen.filter(x => x.total_hours && !x.smartly_employee_code).map(x => x.name);
    if (missing.length) {
      return res.status(400).json({ error: `No Smartly code yet for ${missing.join(', ')}. Add it, or untick them.` });
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="smartly-timesheets-${p.from}-to-${p.to}.csv"`);
    res.send(smartlyLines(chosen));
  } catch (err) {
    console.error('[payroll] export failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Weekly pay summary (admin only) ─────────────────────────────────────────
//
// For checking the week's pay before it is approved: each person's hours,
// their pay rate and hours x rate, like the sheet Fe prepares for Kyle. Pay
// rates are admins' business alone, so office accounts can't reach these.
const adminOnly = requireRole('admin');
const round2 = n => Math.round(n * 100) / 100;

router.get('/pay-summary', adminOnly, async (req, res) => {
  const p = period(req, res); if (!p) return;
  try {
    const people = await weekHours(p.from, p.to);
    const ids = people.map(x => x.user_id);
    const { rows } = await pool.query(
      'SELECT id, pay_rate FROM users WHERE id = ANY($1::uuid[])', [ids]);
    const rate = new Map(rows.map(r => [r.id, r.pay_rate == null ? null : Number(r.pay_rate)]));
    res.json(people.map(x => {
      const payRate = rate.get(x.user_id) ?? null;
      return {
        user_id: x.user_id, name: x.name, role: x.role,
        smartly_employee_code: x.smartly_employee_code,
        total_hours: x.total_hours, days_worked: x.days_worked,
        pay_rate: payRate,
        amount: payRate == null ? null : round2(x.total_hours * payRate),
      };
    }));
  } catch (err) {
    console.error('[payroll] pay summary failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/pay-rate/:userId', adminOnly, async (req, res) => {
  const raw = req.body?.pay_rate;
  let rate = null;
  if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
    rate = Number(String(raw).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(rate) || rate < 0 || rate > 10000) {
      return res.status(400).json({ error: 'A pay rate is dollars per hour, e.g. 32.50' });
    }
    rate = round2(rate);
  }
  try {
    const { rows: [u] } = await pool.query(
      'UPDATE users SET pay_rate = $1, updated_at = NOW() WHERE id = $2 RETURNING id, pay_rate',
      [rate, req.params.userId]);
    if (!u) return res.status(404).json({ error: 'No such person' });
    res.json({ id: u.id, pay_rate: u.pay_rate == null ? null : Number(u.pay_rate) });
  } catch (err) {
    console.error('[payroll] pay rate failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
