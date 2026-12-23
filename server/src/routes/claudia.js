// What Claudia has been doing, for admins: whether she is switched on, what
// she was asked lately, what she did, and what it cost.
const express = require('express');
const router = express.Router();
const pool = require('../db/pool');
const { authenticate, requireRole } = require('../middleware/auth');
const worker = require('../services/claudia/worker');

router.use(authenticate, requireRole('admin'));

router.get('/status', async (req, res) => {
  try {
    const claudia = await worker.claudiaUser();
    const { rows: [month] } = await pool.query(
      `SELECT COUNT(*)::int AS requests,
              COUNT(*) FILTER (WHERE tier = 'simple')::int AS simple,
              COUNT(*) FILTER (WHERE tier = 'standard')::int AS standard,
              COUNT(*) FILTER (WHERE tier = 'complex')::int AS complex,
              COUNT(*) FILTER (WHERE handed_up)::int AS handed_up,
              COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
              COALESCE(SUM(cost_usd), 0)::float AS cost_usd
         FROM claudia_requests
        WHERE created_at >= date_trunc('month', NOW() AT TIME ZONE 'Pacific/Auckland') AT TIME ZONE 'Pacific/Auckland'`);
    res.json({
      ...worker.status(),
      claudia: claudia ? { id: claudia.id, name: claudia.name } : null,
      models: worker.MODELS,
      this_month: month,
    });
  } catch (err) {
    console.error('[claudia] status failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Newest first, 50 at a time; ?before=<created_at of the last one> for more.
router.get('/requests', async (req, res) => {
  // The cursor is Postgres's own text for the time, microseconds and all, so
  // two requests in the same millisecond are neither skipped nor repeated.
  const before = /^\d{4}-\d{2}-\d{2}[ T][\d:.]+([+-]\d{2}(:?\d{2})?|Z)?$/.test(req.query.before || '') ? req.query.before : null;
  try {
    const { rows } = await pool.query(
      `SELECT r.id, r.todo_id, r.job_id, r.request_text, r.status, r.tier, r.routed_by,
              r.handed_up, r.model, r.reply, r.actions, r.cost_usd, r.attempts, r.error,
              r.created_at, r.created_at::text AS cursor, r.finished_at,
              u.name AS requested_by_name, j.job_number, j.external_ref
         FROM claudia_requests r
         LEFT JOIN users u ON u.id = r.requested_by
         LEFT JOIN jobs j ON j.id = r.job_id
        WHERE ($1::timestamptz IS NULL OR r.created_at < $1::timestamptz)
        ORDER BY r.created_at DESC
        LIMIT 50`, [before]);
    res.json(rows);
  } catch (err) {
    console.error('[claudia] list failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Her notes page as she reads it now, and the changes she has made to it.
router.get('/notes', async (req, res) => {
  try {
    const notes = require('../services/claudia/notes');
    const [current, history] = await Promise.all([notes.get(), notes.history()]);
    res.json({ ...current, limit: notes.LIMIT, history });
  } catch (err) {
    console.error('[claudia] notes failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
