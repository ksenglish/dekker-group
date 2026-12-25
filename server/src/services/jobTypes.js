// Job types used to be a plain list of names in settings ('job_types'). They
// now carry defaults with them — which document theme quotes/invoices should
// use, and which forms to put on the job — so each entry is an object.
//
// Everything reads through here so the old string-array shape keeps working:
// existing installs (and the seeded default) are upgraded on read rather than
// needing a data migration, and jobs.type still stores the plain name.

const pool = require('../db/pool');

const DEFAULT_JOB_TYPES = ['Installation', 'Service', 'Inspection', 'Repair', 'Quote Only'];

// A Xero account code, or null. Codes are short letters and digits.
const accountCode = v => {
  const s = v == null ? '' : String(v).trim();
  return /^[A-Za-z0-9._-]{1,20}$/.test(s) ? s : null;
};

// A percentage above 0 up to 100, or null.
const depositPercent = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 100 ? Math.round(n * 100) / 100 : null;
};

function normaliseOne(entry) {
  if (typeof entry === 'string') {
    return { name: entry, theme_id: null, pre_install_form_ids: [], post_install_form_ids: [],
      xero_sales_account_code: null, xero_expense_account_code: null, deposit_percent: null };
  }
  return {
    name: String(entry?.name || '').trim(),
    theme_id: entry?.theme_id || null,
    pre_install_form_ids: Array.isArray(entry?.pre_install_form_ids) ? entry.pre_install_form_ids : [],
    post_install_form_ids: Array.isArray(entry?.post_install_form_ids) ? entry.post_install_form_ids : [],
    // Xero accounts for this type's work (Kyle, 23/12/2026). The sales one is
    // where its invoices' revenue goes unless the invoice says otherwise; the
    // expense one is kept for when the app sends costs to Xero, which it
    // doesn't yet.
    xero_sales_account_code: accountCode(entry?.xero_sales_account_code),
    xero_expense_account_code: accountCode(entry?.xero_expense_account_code),
    // The deposit invoiced when one of its quotes is accepted, as a
    // percentage of the quote (Kyle, 23/12/2026). None: no deposit drafted.
    deposit_percent: depositPercent(entry?.deposit_percent),
  };
}

function normalise(value) {
  const list = Array.isArray(value) && value.length ? value : DEFAULT_JOB_TYPES;
  return list.map(normaliseOne).filter(t => t.name);
}

// `client` lets this join an existing transaction (job creation runs in one).
async function getJobTypes(client = pool) {
  const { rows } = await client.query(`SELECT value FROM settings WHERE key='job_types'`);
  return normalise(rows[0]?.value);
}

async function findJobType(name, client = pool) {
  if (!name) return null;
  const types = await getJobTypes(client);
  const wanted = String(name).trim().toLowerCase();
  return types.find(t => t.name.toLowerCase() === wanted) || null;
}

// Names only — for the dropdowns and filters that predate the config shape.
async function getJobTypeNames(client = pool) {
  return (await getJobTypes(client)).map(t => t.name);
}

module.exports = { DEFAULT_JOB_TYPES, normalise, getJobTypes, getJobTypeNames, findJobType };
