const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const pool = require('../db/pool');
const { authenticate, requireRole, requireDeleter, isSuperAdmin } = require('../middleware/auth');
const { PERMISSIONS, cleanPermissions, GRANTABLE_ROLES } = require('../utils/permissions');
const { sendResetEmail } = require('../controllers/authController');

// Which diaries (Schedule calendars) a user can appear under
const VALID_DIARIES = ['admin', 'sales', 'operations', 'subcontractor'];

function diariesFromRole(role) {
  if (role === 'admin') return ['admin'];
  if (role === 'sales') return ['sales'];
  if (role === 'operations' || role === 'office') return ['operations'];
  if (role === 'subcontractor' || role === 'field_tech') return ['subcontractor'];
  return [];
}

// An hourly cost is optional — an empty box means "not set", which the Time
// tab reports rather than treating as free labour. Anything unparseable or
// negative is stored as not set, for the same reason.
// How this person gets around on a phone: the bottom rail, or a menu. Only
// those two, and anything else reads as the rail, because the rail is what
// everybody has had until now and is the safe thing to land on.
const mobileNav = v => (v === 'menu' ? 'menu' : 'rail');

function costRateOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// Hourly pay rate (migration 157), for the weekly pay summary. Admin only, like
// cost_rate. Unlike cost_rate a bad value is refused rather than quietly
// cleared, since it decides what somebody is shown as owed.
// Returns { value } or { error }; value null means "not set".
function payRateFrom(value) {
  if (value === undefined || value === null || String(value).trim() === '') return { value: null };
  const n = Number(String(value).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 10000) return { error: 'A pay rate is dollars per hour, e.g. 32.50' };
  return { value: Math.round(n * 100) / 100 };
}

// Saves the pay rate, separately from the rest of the account so the long
// insert and update statements stay as they were.
async function savePayRate(id, value) {
  const { rows: [r] } = await pool.query(
    'UPDATE users SET pay_rate = $1 WHERE id = $2 RETURNING pay_rate', [value, id]);
  return r ? (r.pay_rate == null ? null : Number(r.pay_rate)) : null;
}

// Extra access is only offered to the roles it means anything for: an admin
// already has the lot, and a subcontractor's access is their own work on site.
// Switching someone to one of those roles clears whatever was ticked, so a
// stale grant can't come back if they're switched to sales again later.
// Which rates this person may log against. An empty list means every rate,
// stored as NULL so the column says the same thing the rule does.
function rateList(input) {
  if (!Array.isArray(input)) return null;
  const clean = [...new Set(input.map(x => String(x).trim()).filter(Boolean))];
  return clean.length ? JSON.stringify(clean) : null;
}

function permissionsFor(role, input, current) {
  if (!GRANTABLE_ROLES.includes(role)) return {};
  return input !== undefined ? cleanPermissions(input) : (current || {});
}

// Super admin (migration 151) is an admin who can also delete. Only a super
// admin hands it out or takes it away, and only a super admin changes a super
// admin's account — otherwise an admin could reset the owner's password and
// sign in as them, which is the long way round to the delete button.
async function otherActiveSuperAdmins(userId) {
  const { rows: [r] } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM users
      WHERE is_super_admin AND COALESCE(is_active, true) AND id <> $1`, [userId]);
  return r.n;
}

function validDiaries(diaries) {
  return Array.isArray(diaries) && diaries.every(d => VALID_DIARIES.includes(d));
}

// Get all users — any authenticated role can read the team roster (needed by
// the Schedule page to render team-member columns/names for every role, not
// just admin); create/update/delete/invite/unlock stay admin-only below.
router.get('/', authenticate, async (req, res) => {
  try {
    // What each person costs per hour is admin-only — this endpoint is readable
    // by the whole team, so the column is left out of the query entirely rather
    // than fetched and stripped.
    // Hourly cost and who holds which extra access are both admin's business.
    // This endpoint is readable by the whole team, so the columns are left out
    // of the query rather than fetched and stripped.
    const adminOnly = req.user.role === 'admin' ? ', cost_rate, pay_rate::float AS pay_rate, permissions' : '';
    const { rows } = await pool.query(
      `SELECT id, name, email, role, is_super_admin, diaries, default_billing_rate_id, billing_rate_ids, licence_number, mobile, mobile_nav, address, gst_number, gst_registered, is_active, created_at${adminOnly} FROM users ORDER BY name`
    );
    res.json(rows);
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// The extra-access catalogue, so the Users page doesn't keep a second copy of
// it that can drift from the one the checks actually use.
router.get('/permission-options', authenticate, requireRole('admin'), (req, res) => {
  res.json({ permissions: PERMISSIONS, grantable_roles: GRANTABLE_ROLES });
});

// Create user (admin only)
router.post('/', authenticate, requireRole('admin'), async (req, res) => {
  const { name, email, password, role, diaries, default_billing_rate_id, billing_rate_ids,
          licence_number, mobile, mobile_nav,
          address, gst_number, gst_registered, cost_rate, permissions, is_super_admin } = req.body;
  if (!name || !email || !password || !role) {
    return res.status(400).json({ error: 'All fields are required' });
  }
  const payRate = payRateFrom(req.body.pay_rate);
  if (payRate.error) return res.status(400).json({ error: payRate.error });
  if (!['admin', 'sales', 'operations', 'subcontractor', 'office', 'field_tech'].includes(role)) {
    return res.status(400).json({ error: 'Invalid role' });
  }
  if (diaries !== undefined && !validDiaries(diaries)) {
    return res.status(400).json({ error: 'Invalid diaries' });
  }
  if (is_super_admin && !isSuperAdmin(req.user)) {
    return res.status(403).json({ error: 'Only a super admin can make somebody a super admin' });
  }
  if (is_super_admin && role !== 'admin') {
    return res.status(400).json({ error: 'Only an admin can be a super admin' });
  }
  try {
    const password_hash = await bcrypt.hash(password, 12);
    const { rows } = await pool.query(
      'INSERT INTO users (name, email, password_hash, role, diaries, default_billing_rate_id, billing_rate_ids, licence_number, mobile, mobile_nav, address, gst_number, gst_registered, cost_rate, permissions, is_super_admin) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id, name, email, role, is_super_admin, diaries, default_billing_rate_id, billing_rate_ids, licence_number, mobile, mobile_nav, address, gst_number, gst_registered, cost_rate, permissions, created_at',
      [name, email.toLowerCase().trim(), password_hash, role, diaries !== undefined ? diaries : diariesFromRole(role), default_billing_rate_id || null, rateList(billing_rate_ids), licence_number || null, mobile || null,
       mobileNav(mobile_nav), address || null, gst_number || null, !!gst_registered, costRateOrNull(cost_rate),
       permissionsFor(role, permissions, null), !!is_super_admin]
    );
    rows[0].pay_rate = payRate.value == null ? null : await savePayRate(rows[0].id, payRate.value);
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email already in use' });
    res.status(500).json({ error: 'Server error' });
  }
});

// Update user (admin only)
router.put('/:id', authenticate, requireRole('admin'), async (req, res) => {
  const { name, email, role, password, is_active, diaries, default_billing_rate_id, billing_rate_ids,
          licence_number, mobile, mobile_nav,
          address, gst_number, gst_registered, cost_rate, permissions, is_super_admin } = req.body;
  if (req.params.id === req.user.id && is_active === false)
    return res.status(400).json({ error: 'You cannot deactivate your own account' });
  if (diaries !== undefined && !validDiaries(diaries)) {
    return res.status(400).json({ error: 'Invalid diaries' });
  }
  // Left as it was when the request doesn't mention it.
  const payRate = req.body.pay_rate === undefined ? null : payRateFrom(req.body.pay_rate);
  if (payRate?.error) return res.status(400).json({ error: payRate.error });
  // The pay rate, kept or changed, on whatever the update returns.
  const withPayRate = async row => {
    row.pay_rate = payRate
      ? await savePayRate(row.id, payRate.value)
      : (await pool.query('SELECT pay_rate::float AS pay_rate FROM users WHERE id = $1', [row.id])).rows[0]?.pay_rate ?? null;
    return row;
  };
  try {
    // Keep existing diaries/rate/billing details when the request omits them
    const { rows: existingRows } = await pool.query(
      'SELECT diaries, default_billing_rate_id, billing_rate_ids, address, gst_number, gst_registered, cost_rate, permissions, mobile_nav, is_super_admin FROM users WHERE id=$1',
      [req.params.id]
    );
    if (!existingRows[0]) return res.status(404).json({ error: 'User not found' });
    const cur = existingRows[0];

    const requesterIsSuper = isSuperAdmin(req.user);
    if (cur.is_super_admin && !requesterIsSuper) {
      return res.status(403).json({ error: 'Only a super admin can change a super admin\'s account' });
    }
    // Left as it was unless the form says otherwise, and dropped whenever the
    // role stops being admin (the database refuses the flag on anyone else).
    const wantSuper = is_super_admin !== undefined ? !!is_super_admin : cur.is_super_admin;
    const finalSuper = role === 'admin' && wantSuper;
    if (finalSuper !== cur.is_super_admin && !requesterIsSuper) {
      return res.status(403).json({ error: 'Only a super admin can make somebody a super admin' });
    }
    // Never the last one: with no super admin nothing can be deleted, and no
    // screen could put one back.
    const stillActiveSuper = finalSuper && is_active !== false;
    if (cur.is_super_admin && !stillActiveSuper && await otherActiveSuperAdmins(req.params.id) === 0) {
      return res.status(400).json({ error: 'This is the only super admin. Make somebody else a super admin first.' });
    }
    const finalDiaries = diaries !== undefined ? diaries : cur.diaries;
    const finalRateId = default_billing_rate_id !== undefined ? (default_billing_rate_id || null) : cur.default_billing_rate_id;
    const finalAddress = address !== undefined ? (address || null) : cur.address;
    const finalGstNumber = gst_number !== undefined ? (gst_number || null) : cur.gst_number;
    const finalGstRegistered = gst_registered !== undefined ? !!gst_registered : cur.gst_registered;
    const finalCostRate = cost_rate !== undefined ? costRateOrNull(cost_rate) : cur.cost_rate;
    const finalPermissions = permissionsFor(role, permissions, cur.permissions);
    // Left alone where the form did not mention it, so a screen that knows
    // nothing about this setting cannot quietly put somebody back on the rail.
    const finalMobileNav = mobile_nav !== undefined ? mobileNav(mobile_nav) : cur.mobile_nav;
    // Same again: a screen that says nothing about which rates somebody may
    // use must not be able to hand them all of them back.
    const finalRateIds = billing_rate_ids !== undefined
      ? rateList(billing_rate_ids)
      : (cur.billing_rate_ids ? JSON.stringify(cur.billing_rate_ids) : null);

    if (password) {
      const password_hash = await bcrypt.hash(password, 12);
      const { rows } = await pool.query(
        'UPDATE users SET name=$1, email=$2, role=$3, password_hash=$4, is_active=$5, diaries=$6, default_billing_rate_id=$7, licence_number=$8, mobile=$9, mobile_nav=$16, address=$10, gst_number=$11, gst_registered=$12, cost_rate=$13, permissions=$14, billing_rate_ids=$17, is_super_admin=$18, updated_at=NOW() WHERE id=$15 RETURNING id, name, email, role, is_super_admin, diaries, default_billing_rate_id, billing_rate_ids, licence_number, mobile, mobile_nav, address, gst_number, gst_registered, cost_rate, permissions, is_active, created_at',
        [name, email.toLowerCase().trim(), role, password_hash, is_active !== false, finalDiaries, finalRateId, licence_number || null, mobile || null,
         finalAddress, finalGstNumber, finalGstRegistered, finalCostRate, finalPermissions, req.params.id, finalMobileNav, finalRateIds, finalSuper]
      );
      return res.json(await withPayRate(rows[0]));
    }
    const { rows } = await pool.query(
      'UPDATE users SET name=$1, email=$2, role=$3, is_active=$4, diaries=$5, default_billing_rate_id=$6, licence_number=$7, mobile=$8, mobile_nav=$15, address=$9, gst_number=$10, gst_registered=$11, cost_rate=$12, permissions=$13, billing_rate_ids=$16, is_super_admin=$17, updated_at=NOW() WHERE id=$14 RETURNING id, name, email, role, is_super_admin, diaries, default_billing_rate_id, billing_rate_ids, licence_number, mobile, mobile_nav, address, gst_number, gst_registered, cost_rate, permissions, is_active, created_at',
      [name, email.toLowerCase().trim(), role, is_active !== false, finalDiaries, finalRateId, licence_number || null, mobile || null,
       finalAddress, finalGstNumber, finalGstRegistered, finalCostRate, finalPermissions, req.params.id, finalMobileNav, finalRateIds, finalSuper]
    );
    res.json(await withPayRate(rows[0]));
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email already in use' });
    res.status(500).json({ error: 'Server error' });
  }
});

// Send invite email (admin only)
router.post('/:id/invite', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, name, email FROM users WHERE id=$1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    const { name, email } = rows[0];
    await sendResetEmail({
      userId: rows[0].id, userEmail: email, userName: name,
      subject: `You've been invited to Dekker App`,
      bodyHeading: `Welcome to Dekker App, ${name}!`,
      bodyText: `You've been added as a team member. Click the button below to set your password and get started.`,
      buttonLabel: 'Set My Password',
    });
    res.json({ message: `Invite sent to ${email}` });
  } catch (err) {
    console.error('Invite error:', err);
    res.status(500).json({ error: err.message || 'Failed to send invite' });
  }
});

// Unlock account — clear login_attempts for this user's email (admin only)
router.post('/:id/unlock', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT email FROM users WHERE id=$1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    await pool.query('DELETE FROM login_attempts WHERE identifier = $1', [rows[0].email.toLowerCase()]);
    res.json({ message: `Account unlocked for ${rows[0].email}` });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// Delete user (admin; a super admin account only by a super admin). Goes to the recycle bin.
router.delete('/:id', authenticate, requireDeleter, async (req, res) => {
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: 'Cannot delete your own account' });
  }
  try {
    const { rows: [target] } = await pool.query('SELECT is_super_admin FROM users WHERE id = $1', [req.params.id]);
    if (target?.is_super_admin && !isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Only a super admin can delete a super admin account.' });
    }
    if (target?.is_super_admin && await otherActiveSuperAdmins(req.params.id) === 0) {
      return res.status(400).json({ error: 'This is the only super admin. Make somebody else a super admin first.' });
    }
    await pool.query('DELETE FROM users WHERE id = $1', [req.params.id]);
    res.json({ message: 'User deleted' });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
