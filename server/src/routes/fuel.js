// Fuel — what the team put in the tanks, and who.
//
// The receipts come in through the office mailbox like everything else. What
// makes them different is that the question asked of them is not "which job"
// but "which person", and nothing in the app could answer that: a fuel receipt
// has no job number on it, so every one of them was read by the model, found
// to have no job, and dropped into PDF Check to be filed by hand.
//
// So: /receipt reads one and files it, and the rest of this is the report —
// by member, by period, over any range.
const express = require('express');
const router = express.Router();
const pool = require('../db/pool');
const { authenticate, requireRole, authenticateAutomation } = require('../middleware/auth');
const fuelIntake = require('../services/fuelIntake');

const { ZONE } = fuelIntake;

// ── Intake ───────────────────────────────────────────────────────────────────

// A receipt, as text and as the PDF it came from.
//
// The mailbox scanner calls this before it calls the model, because a fuel
// receipt is laid out the same way every time and reading it in code is both
// free and exact. A document this cannot read comes back { fuel: false } and
// the scanner carries on to the model as it does today — so the worst case of
// being wrong here is the behaviour we already have.
router.post('/receipt', authenticateAutomation, async (req, res) => {
  const { text, document_base64, mime_type, filename } = req.body || {};
  if (!text || String(text).trim().length < 20) {
    return res.status(400).json({ error: 'text required' });
  }
  try {
    const result = await fuelIntake.recordReceipt({
      text: String(text),
      dataUrl: document_base64 || null,
      mimeType: mime_type || 'application/pdf',
      filename: filename || null,
    });
    res.status(result.fuel && !result.duplicate ? 201 : 200).json(result);
  } catch (err) {
    console.error('[fuel] receipt failed:', err.message);
    res.status(500).json({ error: 'Could not record that fuel receipt' });
  }
});

// Everything below is somebody looking at the figures. Admin only: the fuel
// report is spending, and it is also a record of who filled up where and when,
// which is nobody's business but the people who run the place. The receipt
// poster above keeps its API key and is untouched — a docket still files
// itself whoever is looking.
router.use(authenticate);
router.use(requireRole('admin'));

// ── The report ───────────────────────────────────────────────────────────────

// Only these, and never interpolated: date_trunc takes the unit as a value,
// so the list is what keeps anything else out of the query.
const GROUPS = ['day', 'week', 'month', 'year'];

// A date as the app writes them, or nothing. An unparseable range must not
// quietly become "everything" — it comes back as a 400 so a typo in a URL is
// visible rather than being answered with the wrong figures.
const asDate = v => {
  const s = String(v || '').trim();
  if (!s) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined;
};

// Every fill in the range, added up three ways: the team, each member, and
// each period. One request, because a report that draws in three stages shows
// three different totals while it loads.
router.get('/summary', async (req, res) => {
  const from = asDate(req.query.from);
  const to = asDate(req.query.to);
  if (from === undefined || to === undefined) {
    return res.status(400).json({ error: 'from and to must be dates, as YYYY-MM-DD' });
  }
  const group = GROUPS.includes(String(req.query.group)) ? String(req.query.group) : 'month';

  // The range is in New Zealand days, because that is what somebody asking
  // for "last week" means. A fill at 7pm on the Friday belongs to the Friday.
  const where = `WHERE ($1::date IS NULL OR (p.purchased_at AT TIME ZONE $3)::date >= $1::date)
                   AND ($2::date IS NULL OR (p.purchased_at AT TIME ZONE $3)::date <= $2::date)`;
  const args = [from, to, ZONE];

  try {
    // Who. Grouped by the person where the member has been matched to one, so
    // two cards issued to the same man count as one man; by the member name
    // where he is not on the Users page at all.
    const { rows: members } = await pool.query(
      `SELECT COALESCE(p.user_id::text, 'member:' || p.member_key) AS key,
              MIN(p.user_id::text) AS user_id,
              COALESCE(MAX(u.name), MAX(p.member_name)) AS name,
              COUNT(*)::int AS fills,
              COALESCE(SUM(p.litres), 0)::float AS litres,
              COALESCE(SUM(p.total_cents), 0)::bigint AS total_cents,
              COALESCE(SUM(p.gst_cents), 0)::bigint AS gst_cents,
              MAX(p.purchased_at) AS last_fill,
              BOOL_OR(p.user_id IS NULL) AS unmatched
         FROM fuel_purchases p
         LEFT JOIN users u ON u.id = p.user_id
         ${where}
         GROUP BY COALESCE(p.user_id::text, 'member:' || p.member_key)
         ORDER BY total_cents DESC`,
      args
    );

    // When. The whole team, period by period, so the shape of it is visible
    // rather than only the total.
    const { rows: periods } = await pool.query(
      `SELECT TO_CHAR(DATE_TRUNC($4, p.purchased_at AT TIME ZONE $3), 'YYYY-MM-DD') AS period,
              COUNT(*)::int AS fills,
              COALESCE(SUM(p.litres), 0)::float AS litres,
              COALESCE(SUM(p.total_cents), 0)::bigint AS total_cents
         FROM fuel_purchases p
         ${where}
         GROUP BY 1
         ORDER BY 1`,
      [...args, group]
    );

    // Both at once, which is the table somebody actually wants: this person,
    // that week.
    const { rows: grid } = await pool.query(
      `SELECT COALESCE(p.user_id::text, 'member:' || p.member_key) AS key,
              TO_CHAR(DATE_TRUNC($4, p.purchased_at AT TIME ZONE $3), 'YYYY-MM-DD') AS period,
              COALESCE(SUM(p.litres), 0)::float AS litres,
              COALESCE(SUM(p.total_cents), 0)::bigint AS total_cents
         FROM fuel_purchases p
         ${where}
         GROUP BY 1, 2
         ORDER BY 2, 1`,
      [...args, group]
    );

    const { rows: [totals] } = await pool.query(
      `SELECT COUNT(*)::int AS fills,
              COALESCE(SUM(p.litres), 0)::float AS litres,
              COALESCE(SUM(p.total_cents), 0)::bigint AS total_cents,
              COALESCE(SUM(p.gst_cents), 0)::bigint AS gst_cents,
              COUNT(*) FILTER (WHERE p.user_id IS NULL)::int AS unmatched_fills
         FROM fuel_purchases p
         ${where}`,
      args
    );

    // Documents already in the app that have never been looked at for fuel.
    // Months of Gull receipts went to PDF Check before any of this existed,
    // and they are still here with the litres still on them.
    const { rows: [{ count: pending }] } = await pool.query(
      `SELECT COUNT(*)::int AS count
         FROM job_cost_scans s
        WHERE s.fuel_checked_at IS NULL
          AND s.job_id IS NULL
          AND s.status IN ('unmatched', 'filed')
          AND (s.storage_key IS NOT NULL OR s.document_base64 IS NOT NULL)`
    );

    res.json({ from, to, group, zone: ZONE, totals, members, periods, grid, pending });
  } catch (err) {
    console.error('[fuel] summary failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Every fill, one row each, for a member or for everybody. The receipt it was
// read off comes with it, so a figure somebody disputes can be opened.
router.get('/purchases', async (req, res) => {
  const from = asDate(req.query.from);
  const to = asDate(req.query.to);
  if (from === undefined || to === undefined) {
    return res.status(400).json({ error: 'from and to must be dates, as YYYY-MM-DD' });
  }
  const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 500));
  try {
    const { rows } = await pool.query(
      `SELECT p.id, p.scan_id, p.user_id, p.member_name, p.member_key,
              p.purchased_at, p.site, p.grade, p.litres,
              p.fuel_cents, p.total_cents, p.gst_cents, p.price_per_litre_tenths,
              p.card_last4, p.reference, p.supplier,
              u.name AS user_name, s.folder_id, f.name AS folder_name
         FROM fuel_purchases p
         LEFT JOIN users u ON u.id = p.user_id
         LEFT JOIN job_cost_scans s ON s.id = p.scan_id
         LEFT JOIN cost_folders f ON f.id = s.folder_id
        WHERE ($1::date IS NULL OR (p.purchased_at AT TIME ZONE $3)::date >= $1::date)
          AND ($2::date IS NULL OR (p.purchased_at AT TIME ZONE $3)::date <= $2::date)
          AND ($4::text IS NULL OR p.user_id::text = $4 OR p.member_key = $4)
        ORDER BY p.purchased_at DESC
        LIMIT $5`,
      [from, to, ZONE, req.query.who ? String(req.query.who) : null, limit]
    );
    res.json(rows);
  } catch (err) {
    console.error('[fuel] purchases failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── The ones that were already here ──────────────────────────────────────────

// Go through the documents already in the app and find the fuel in them.
//
// Every Gull receipt that arrived before this report existed is still here,
// in PDF Check or in a folder somebody put it in, with the litres still
// printed on it. This opens them and reads them — no model, no OCR, nothing
// to pay for — and records the fills it finds.
//
// A batch at a time, because there may be a year of them and a request that
// runs for two minutes is a request that fails. `remaining` says whether
// there is more to do; the page presses again until there is not.
router.post('/rescan', requireRole('admin'), async (req, res) => {
  try {
    const result = await fuelIntake.rescanExisting({
      limit: Math.min(500, Math.max(1, parseInt(req.body?.limit, 10) || 120)),
    });
    res.json(result);
  } catch (err) {
    console.error('[fuel] rescan failed:', err.message);
    res.status(500).json({ error: 'Could not read the documents already here' });
  }
});

// ── Members ──────────────────────────────────────────────────────────────────

// Everyone Gull has billed us for, and who each one is here. A member with no
// user against them is the one thing in this report that wants attention: the
// fills still count, but they count under a name rather than a person.
router.get('/members', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT m.member_key, m.display_name, m.user_id, m.folder_id, m.first_seen, m.last_seen,
              u.name AS user_name, u.is_active AS user_active, f.name AS folder_name,
              (SELECT COUNT(*)::int FROM fuel_purchases p WHERE p.member_key = m.member_key) AS fills,
              (SELECT COALESCE(SUM(p.total_cents), 0)::bigint FROM fuel_purchases p
                WHERE p.member_key = m.member_key) AS total_cents
         FROM fuel_members m
         LEFT JOIN users u ON u.id = m.user_id
         LEFT JOIN cost_folders f ON f.id = m.folder_id
         ORDER BY m.user_id IS NULL DESC, m.display_name`
    );
    res.json(rows);
  } catch (err) {
    console.error('[fuel] members failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Say who a member is. Applies to the fills already recorded as well as to
// the ones still to come — somebody doing this once should not then have to go
// back through three months of receipts.
router.put('/members/:key', requireRole('admin'), async (req, res) => {
  const userId = req.body?.user_id ? String(req.body.user_id) : null;
  try {
    if (userId) {
      const { rows: [user] } = await pool.query('SELECT id FROM users WHERE id = $1', [userId]);
      if (!user) return res.status(404).json({ error: 'That person is not on the Users page' });
    }
    const result = await fuelIntake.linkMember(req.params.key, userId, req.user.id);
    if (!result) return res.status(404).json({ error: 'No fuel member by that name' });
    res.json(result);
  } catch (err) {
    console.error('[fuel] link failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
