const { verifyAccessToken } = require('../utils/jwt');

// Map new role names to their permission equivalents
// sales/operations behave like 'office'; subcontractor behaves like 'field_tech'
function normaliseRole(role) {
  if (role === 'sales' || role === 'operations') return 'office';
  if (role === 'subcontractor') return 'field_tech';
  return role;
}

function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }
  const token = authHeader.split(' ')[1];
  try {
    req.user = verifyAccessToken(token);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(403).json({ error: 'Insufficient permissions' });
    const effective = normaliseRole(req.user.role);
    if (!roles.includes(req.user.role) && !roles.includes(effective)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

// A super admin is an admin with the flag from migration 151. Deleting was
// theirs alone for a while (#5); it is every admin's again now that nothing
// deleted is lost: it goes to the recycle bin, and putting it back is the
// super admin's (routes/recycleBin.js).
function isSuperAdmin(user) {
  return !!user && user.role === 'admin' && user.super_admin === true;
}

const SUPER_ADMIN_ONLY = 'Only a super admin can do this. Ask Kyle, or whoever holds super admin.';
const ADMIN_ONLY_DELETE = 'Only an admin can delete this.';

function requireSuperAdmin(req, res, next) {
  if (!isSuperAdmin(req.user)) return res.status(403).json({ error: SUPER_ADMIN_ONLY });
  next();
}

// Everything deleted while this runs goes to the recycle bin. On its own for
// a route anyone may use but only some may delete through (the controller
// decides); with the admin check below for the delete buttons.
function recycles(req, res, next) {
  require('../utils/recycleContext').run(req, next);
}

// The delete buttons: admins, and what they delete goes to the bin.
const isAdminUser = user => !!user && user.role === 'admin';
function requireAdminDelete(req, res, next) {
  if (!isAdminUser(req.user)) return res.status(403).json({ error: ADMIN_ONLY_DELETE });
  next();
}
const requireDeleter = [requireAdminDelete, recycles];

// Invoices and Leads used to take an exact-role check here, to stop sales and
// operations arriving via the office equivalence above. They now use
// requirePermission in utils/permissions, which keeps them out by default and
// can be opened for one person — so nothing wants a raw-role check any more.

// Accepts either a user JWT or the AUTOMATION_API_KEY env var in X-API-Key header
function authenticateAutomation(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (apiKey && apiKey === process.env.AUTOMATION_API_KEY) {
    req.user = { id: 'automation', role: 'admin', name: 'Automation' };
    return next();
  }
  return authenticate(req, res, next);
}

module.exports = {
  authenticate, requireRole, normaliseRole, authenticateAutomation,
  isSuperAdmin, requireSuperAdmin, SUPER_ADMIN_ONLY,
  requireDeleter, recycles, ADMIN_ONLY_DELETE,
};
