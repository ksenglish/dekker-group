// Shared role checks for Customers, Jobs, and Schedule permissions.
// Mirrors the equivalent checks in server/src/middleware/auth.js.
//
// Three tiers: admin (full edit/delete), sales/operations/office (can create
// and do routine actions like status changes, rescheduling, notes — and edit
// customer details), field_tech/subcontractor (view only).
const VIEW_ONLY_ROLES = ['field_tech', 'subcontractor'];
// The roles the server's requireRole('admin', 'office') lets through — sales
// and operations both normalise to office in middleware/auth.js.
const OFFICE_LEVEL_ROLES = ['admin', 'office', 'sales', 'operations'];

export function isAdmin(role) { return role === 'admin'; }
export function canAct(role) { return !VIEW_ONLY_ROLES.includes(role); }

// Whoever the server lets through requireRole('admin', 'office'). Used to
// decide whether to offer an action that reaches somebody outside the app, such
// as emailing a work programme to a subcontractor.
export function isOfficeLevel(role) { return OFFICE_LEVEL_ROLES.includes(role); }

// Whoever can create a customer can also correct one. Deleting and merging
// stay admin-only — those lose or rewrite history, editing a phone number
// doesn't.
export function canEditCustomer(role) { return OFFICE_LEVEL_ROLES.includes(role); }

// ── Extra access granted to one person, on top of their role ────────────────
//
// The server decides what anyone can actually reach; this only decides what to
// put on screen, so nobody is shown a section that will refuse them. The
// catalogue of keys and their wording lives on the server
// (server/src/utils/permissions.js) and the Users page fetches it, so there is
// no second copy of it here to drift.
export function can(user, key) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return user.permissions?.[key] === true;
}

// Who may stand in front of a customer and price work: the Sales Presenter
// and the calculators behind it. Admin and sales. Deliberately narrower than
// isOfficeLevel — operations and office schedule and invoice the work, they
// do not sit at the kitchen table selling it.
export function canPresent(role) { return role === 'admin' || role === 'sales'; }

// What things cost us: what was paid for a job's materials, what the stock on
// a van is worth, what a tool cost. Admin always, anybody else by a tick on
// the Users page.
//
// The server leaves those figures out of the response for everybody else, so
// this is about not drawing an empty column rather than about keeping a
// secret — a page that asks is a page that shows quantities only.
export function canSeeCosts(user) { return can(user, 'costs'); }

// A super admin is an admin with the flag set on the Users page: they see the
// recycle bin and can put back what was deleted (Reports › Recycle bin).
export function isSuperAdmin(user) {
  return !!user && user.role === 'admin' && user.is_super_admin === true;
}

// Deleting: any admin. Nothing is lost by it, everything deleted goes to the
// recycle bin. The server refuses everybody else (middleware/auth.js →
// requireDeleter); this only decides whether to show the button.
export function mayDelete(user) {
  return !!user && user.role === 'admin';
}
