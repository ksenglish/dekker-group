const router = require('express').Router();
const { authenticate, requireRole, requireDeleter } = require('../middleware/auth');
const c = require('../controllers/settingsController');
const { buildPDF } = require('../utils/pdf');
const { testConnection, getEmailSettings } = require('../utils/email');
const { getXeroConnection, saveXeroConnection } = require('../utils/xero');
const jobTypes = require('../services/jobTypes');
const { themeRowToJson, getDefaultTheme, getThemeById, DOCUMENT_TYPES } = require('../utils/documentThemes');
// Terms are written in the rich text editor now, so they arrive as HTML from a
// client that could have been modified. Same allowlist the quote description
// uses — it already covers exactly the tags that editor emits.
const { sanitizeHtml } = require('../utils/sanitizeHtml');
const pool = require('../db/pool');

router.get('/', authenticate, c.get);
router.put('/', authenticate, requireRole('admin', 'office'), c.update);

// ── Website Pricing ──────────────────────────────────────────────────────
// Whether dekkerair.co.nz may show prices from the price list, and the
// installation charge added to each unit. Admin only — turning this on
// publishes those prices on the open internet.
const { getPublicPricing, savePublicPricing } = require('../utils/publicPricing');

router.get('/website-pricing', authenticate, requireRole('admin'), async (req, res) => {
  try {
    res.json(await getPublicPricing());
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/website-pricing', authenticate, requireRole('admin'), async (req, res) => {
  const { enabled, installCents } = req.body || {};
  if (installCents != null && (!Number.isFinite(Number(installCents)) || Number(installCents) < 0)) {
    return res.status(400).json({ error: 'Installation cost must be zero or more' });
  }
  try {
    res.json(await savePublicPricing({ enabled, installCents }));
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── Document Themes ──────────────────────────────────────────────────────
// Quotes and invoices each pick a theme (logo, trading name, brand colour,
// free-text contact details) instead of a single global company profile.

// Whether the document calls itself a Quote or an Estimate. The column has a
// CHECK constraint, so an unknown value would be a 500 rather than a 400 —
// catch it here and fall back to Quote if it's simply missing.
const documentTypeOrNull = value => {
  if (value == null || value === '') return 'Quote';
  return DOCUMENT_TYPES.includes(value) ? value : null;
};

router.get('/themes', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM document_themes ORDER BY archived, is_default DESC, name');
    res.json(rows.map(themeRowToJson));
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.post('/themes', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const { name, documentType, emailTemplateId, companyName, gstNumber, contactDetails, paymentTerms, termsAndConditions, quoteDescription, brandColour, logoBase64, logoSize, logoPosition, contactPosition, transparentHeader, footerLine1, footerLine2 } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: 'Theme name is required' });
  const docType = documentTypeOrNull(documentType);
  if (!docType) return res.status(400).json({ error: 'Document type must be Quote or Estimate' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO document_themes (name, document_type, email_template_id, company_name, gst_number, contact_details, payment_terms, terms_and_conditions, quote_description, brand_colour, logo_base64, logo_size, logo_position, contact_position, transparent_header, footer_line1, footer_line2)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
      [name.trim(), docType, emailTemplateId || null, companyName || 'DEKKER GROUP', gstNumber || null, contactDetails || null, paymentTerms || null, termsAndConditions ? sanitizeHtml(termsAndConditions) : null,
       quoteDescription ? sanitizeHtml(quoteDescription) : null, brandColour || '#1e40af',
       logoBase64 || null, logoSize || 'medium', logoPosition || 'left', contactPosition || 'right', !!transparentHeader,
       footerLine1 || 'Thank you for your business.', footerLine2 || '']
    );
    // First theme ever created becomes the default automatically.
    const { rows: [{ count }] } = await pool.query('SELECT COUNT(*) FROM document_themes');
    if (Number(count) === 1) {
      await pool.query('UPDATE document_themes SET is_default=true WHERE id=$1', [rows[0].id]);
      rows[0].is_default = true;
    }
    res.status(201).json(themeRowToJson(rows[0]));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
});

router.put('/themes/:id', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const { name, documentType, emailTemplateId, companyName, gstNumber, contactDetails, paymentTerms, termsAndConditions, quoteDescription, brandColour, logoBase64, logoSize, logoPosition, contactPosition, transparentHeader, footerLine1, footerLine2 } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: 'Theme name is required' });
  const docType = documentTypeOrNull(documentType);
  if (!docType) return res.status(400).json({ error: 'Document type must be Quote or Estimate' });
  try {
    const { rows } = await pool.query(
      `UPDATE document_themes SET name=$1, document_type=$2, email_template_id=$3, company_name=$4, gst_number=$5, contact_details=$6, payment_terms=$7, terms_and_conditions=$8, quote_description=$9, brand_colour=$10,
         logo_base64=$11, logo_size=$12, logo_position=$13, contact_position=$14, transparent_header=$15,
         footer_line1=$16, footer_line2=$17, updated_at=NOW()
       WHERE id=$18 RETURNING *`,
      [name.trim(), docType, emailTemplateId || null, companyName || 'DEKKER GROUP', gstNumber || null, contactDetails || null, paymentTerms || null, termsAndConditions ? sanitizeHtml(termsAndConditions) : null,
       quoteDescription ? sanitizeHtml(quoteDescription) : null, brandColour || '#1e40af',
       logoBase64 || null, logoSize || 'medium', logoPosition || 'left', contactPosition || 'right', !!transparentHeader,
       footerLine1 || 'Thank you for your business.', footerLine2 || '', req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Theme not found' });
    res.json(themeRowToJson(rows[0]));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
});

router.post('/themes/:id/set-default', authenticate, requireRole('admin', 'office'), async (req, res) => {
  try {
    await pool.query('UPDATE document_themes SET is_default=false WHERE is_default=true');
    const { rows } = await pool.query(
      'UPDATE document_themes SET is_default=true, archived=false, updated_at=NOW() WHERE id=$1 RETURNING *',
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Theme not found' });
    res.json(themeRowToJson(rows[0]));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
});

router.patch('/themes/:id/archive', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const { archived } = req.body;
  try {
    const { rows: [theme] } = await pool.query('SELECT is_default FROM document_themes WHERE id=$1', [req.params.id]);
    if (!theme) return res.status(404).json({ error: 'Theme not found' });
    if (theme.is_default && archived) return res.status(400).json({ error: 'Set another theme as default before archiving this one' });
    const { rows } = await pool.query(
      'UPDATE document_themes SET archived=$1, updated_at=NOW() WHERE id=$2 RETURNING *',
      [!!archived, req.params.id]
    );
    res.json(themeRowToJson(rows[0]));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
});

// Preview PDF using the default theme with sample data
router.get('/preview-pdf', authenticate, requireRole('admin', 'office'), async (req, res) => {
  try {
    const theme = req.query.theme_id ? await getThemeById(req.query.theme_id) : await getDefaultTheme();
    const pdf = await buildPDF({
      // Headed the same way a real document on this theme would be, so the
      // preview is the way to check Quote vs Estimate before sending one.
      type: theme?.documentType === 'Estimate' ? 'Estimate' : 'Quote',
      number: 'Q-PREVIEW',
      customer: { name: 'Sample Customer', company: 'Sample Company Ltd', email: 'customer@example.com', phone: '+64 21 000 000' },
      items: [
        { description: 'Supply & install heat pump unit', quantity: 1, unit_price: 250000 },
        { description: 'Installation labour (4 hrs)', quantity: 4, unit_price: 12500 },
        { description: 'Refrigerant pipework', quantity: 1, unit_price: 45000 },
      ],
      subtotal: 347500, gst: 52125, total: 399625, status: 'draft',
      notes: `This is a sample ${theme?.documentType === 'Estimate' ? 'estimate' : 'quote'} to preview your theme. All values are for demonstration only.`,
      issuedAt: new Date(), theme,
    });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="preview.pdf"' });
    res.send(pdf);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Preview failed' }); }
});

// Get email settings
router.get('/email', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const s = await getEmailSettings();
    if (!s) return res.json({ provider: 'smtp', user: '', pass: '', from: '', fromName: 'Dekker Group', host: 'smtp-relay.brevo.com', port: 587 });
    const safe = { ...s };
    if (safe.pass) safe.pass = '••••••••';
    res.json(safe);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// Save email settings
router.put('/email', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const incoming = req.body;
    // If password is masked, keep existing
    if (incoming.pass === '••••••••') {
      const existing = await getEmailSettings();
      incoming.pass = existing?.pass || '';
    }
    const settings = {
      provider: incoming.provider || 'smtp',
      host: incoming.host || 'smtp.gmail.com',
      port: parseInt(incoming.port) || 465,
      secure: incoming.secure !== false,
      user: incoming.user || '',
      pass: incoming.pass || '',
      from: incoming.from || incoming.user || '',
      fromName: incoming.fromName || 'Dekker Group',
    };
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('email', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=NOW()`,
      [JSON.stringify(settings)]
    );
    const safe = { ...settings, pass: settings.pass ? '••••••••' : '' };
    res.json(safe);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
});

// Test email connection
router.post('/email/test', authenticate, requireRole('admin'), async (req, res) => {
  try {
    // Save first so testConnection picks up the latest
    const incoming = req.body;
    if (incoming.pass === '••••••••') {
      const existing = await getEmailSettings();
      incoming.pass = existing?.pass || '';
    }
    await testConnection(incoming);
    res.json({ ok: true, message: '✓ Connected successfully — emails are ready to send' });
  } catch (err) { res.status(400).json({ ok: false, message: err.message }); }
});

// Job Types (stored in settings table as JSON)
const DEFAULT_JOB_TYPES = ['Installation', 'Service', 'Inspection', 'Repair', 'Quote Only'];

// Names only — the job editor, filters and lead intake all just want the list of
// type names, and predate types carrying defaults with them.
router.get('/job-types', authenticate, async (req, res) => {
  try {
    res.json(await jobTypes.getJobTypeNames());
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// Full config, including each type's default document theme and forms
router.get('/job-types/config', authenticate, async (req, res) => {
  try {
    res.json(await jobTypes.getJobTypes());
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/job-types/config', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const types = req.body;
  if (!Array.isArray(types)) return res.status(400).json({ error: 'Array required' });
  const cleaned = jobTypes.normalise(types);
  if (!cleaned.length) return res.status(400).json({ error: 'At least one job type is required' });
  const seen = new Set();
  for (const t of cleaned) {
    const key = t.name.toLowerCase();
    if (seen.has(key)) return res.status(400).json({ error: `Duplicate job type "${t.name}"` });
    seen.add(key);
  }
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('job_types', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=NOW()`,
      [JSON.stringify(cleaned)]
    );
    res.json(cleaned);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// Legacy shape (plain names). Kept working, but merged against the stored
// config so saving a name list can't silently drop each type's theme/form
// defaults.
router.put('/job-types', authenticate, requireRole('admin', 'office'), async (req, res) => {
  try {
    const names = req.body;
    if (!Array.isArray(names)) return res.status(400).json({ error: 'Array required' });
    const existing = await jobTypes.getJobTypes();
    const types = jobTypes.normalise(names).map(t => {
      const prior = existing.find(e => e.name.toLowerCase() === t.name.toLowerCase());
      return prior ? { ...prior, name: t.name } : t;
    });
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('job_types', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=NOW()`,
      [JSON.stringify(types)]
    );
    res.json(types);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// Job Statuses — ordered, admin-editable list. "protected" statuses drive
// automation elsewhere (jobController's recurring-job/quote-prompt logic,
// quoteController's quoted/invoiced auto-transitions, invoiceController's
// paid->complete transition, scheduleController's scheduled auto-transition,
// JobDetail's timer visibility) and can be recoloured/relabelled/reordered
// but never deleted or have their key changed. Custom statuses added on top
// can be freely added, reordered, relabelled and deleted.
const PROTECTED_STATUS_KEYS = ['new', 'quoted', 'scheduled', 'in_progress', 'invoiced', 'complete', 'cancelled'];
const DEFAULT_STATUSES = [
  { key: 'new',         label: 'New',         color: '#1e40af', protected: true },
  { key: 'quoted',      label: 'Quoted',      color: '#7c3aed', protected: true },
  { key: 'scheduled',   label: 'Scheduled',   color: '#0891b2', protected: true },
  { key: 'in_progress', label: 'In Progress', color: '#d97706', protected: true },
  { key: 'invoiced',    label: 'Invoiced',    color: '#9333ea', protected: true },
  { key: 'complete',    label: 'Complete',    color: '#16a34a', protected: true },
  { key: 'cancelled',   label: 'Cancelled',   color: '#6b7280', protected: true },
];
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

router.get('/job-statuses', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT value FROM settings WHERE key='job_statuses'`);
    if (rows[0]?.value) return res.json(rows[0].value);
    // First load — carry over any colours already saved under the old
    // job_status_colours key so nobody loses their existing customisation.
    const { rows: legacy } = await pool.query(`SELECT value FROM settings WHERE key='job_status_colours'`);
    const legacyColours = legacy[0]?.value || {};
    res.json(DEFAULT_STATUSES.map(s => ({ ...s, color: legacyColours[s.key] || s.color })));
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/job-statuses', authenticate, requireRole('admin', 'office'), async (req, res) => {
  try {
    const statuses = req.body;
    if (!Array.isArray(statuses) || statuses.length === 0) return res.status(400).json({ error: 'Array required' });
    const seenKeys = new Set();
    for (const s of statuses) {
      if (!s.key || typeof s.key !== 'string') return res.status(400).json({ error: 'Every status needs a key' });
      if (seenKeys.has(s.key)) return res.status(400).json({ error: `Duplicate status key "${s.key}"` });
      seenKeys.add(s.key);
      if (!s.label || !s.label.trim()) return res.status(400).json({ error: 'Every status needs a label' });
      if (!HEX_RE.test(s.color || '')) return res.status(400).json({ error: `Invalid colour for "${s.label}" — must be a hex value like #1e40af` });
    }
    // Protected keys from the currently-saved list (or defaults, on first
    // save) must still all be present — recolour/relabel/reorder freely, but
    // deleting or renaming the key of one isn't allowed.
    const { rows } = await pool.query(`SELECT value FROM settings WHERE key='job_statuses'`);
    const current = rows[0]?.value || DEFAULT_STATUSES;
    const requiredKeys = current.filter(s => s.protected).map(s => s.key);
    const missing = requiredKeys.filter(k => !seenKeys.has(k));
    if (missing.length) return res.status(400).json({ error: `These statuses can't be deleted: ${missing.join(', ')}` });
    const cleaned = statuses.map(s => ({
      key: s.key, label: s.label.trim(), color: s.color,
      protected: requiredKeys.includes(s.key),
    }));
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('job_statuses', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=NOW()`,
      [JSON.stringify(cleaned)]
    );
    res.json(cleaned);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// Legacy flat {status: hexColour} shape — kept for the Schedule page's
// appointment colouring, now just derived from job_statuses.
router.get('/job-status-colours', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT value FROM settings WHERE key='job_statuses'`);
    const list = rows[0]?.value || DEFAULT_STATUSES;
    res.json(Object.fromEntries(list.map(s => [s.key, s.color])));
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// Job Templates
router.get('/job-templates', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM job_templates ORDER BY sort_order, name');
    res.json(rows);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.post('/job-templates', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const { name, type, description, priority, is_recurring, recurrence_interval } = req.body;
  if (!name) return res.status(400).json({ error: 'Name required' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO job_templates (name, type, description, priority, is_recurring, recurrence_interval)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [name, type || null, description || null, priority || 'medium',
       is_recurring || false, recurrence_interval || 'annual']
    );
    res.status(201).json(rows[0]);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/job-templates/:id', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const { name, type, description, priority, is_recurring, recurrence_interval } = req.body;
  try {
    const { rows } = await pool.query(
      `UPDATE job_templates SET name=$1, type=$2, description=$3, priority=$4,
         is_recurring=$5, recurrence_interval=$6
       WHERE id=$7 RETURNING *`,
      [name, type || null, description || null, priority || 'medium',
       is_recurring || false, recurrence_interval || 'annual', req.params.id]
    );
    res.json(rows[0]);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.delete('/job-templates/:id', authenticate, requireDeleter, async (req, res) => {
  try {
    await pool.query('DELETE FROM job_templates WHERE id=$1', [req.params.id]);
    res.json({ message: 'Deleted' });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// Billing rates
const { DEFAULT_GRACE_MINUTES: DEFAULT_GRACE } = require('../services/timeAgainstDiary');
const DEFAULT_BILLING_RATES = [
  { id: 'standard',     label: 'Standard',        rate: 0 },
  { id: 'overtime',     label: 'Overtime',         rate: 0 },
  { id: 'after_hours',  label: 'After Hours',      rate: 0 },
  { id: 'public_hol',   label: 'Public Holiday',   rate: 0 },
  { id: 'subcontractor',label: 'Subcontractor',    rate: 0 },
];

// How many minutes either side of a booking still count as that booking.
// Lives next to the rates because it is read on the same screen.
// ── Where our own yard is ───────────────────────────────────────────────────
//
// Kept apart from the address on the letterhead on purpose. That one is what
// goes on a quote; this is where a truck is sent. The day the two differ,
// nobody should find out from a supplier who delivered a pallet to the wrong
// place.
const DEPOT_FALLBACK = '15 Dekker Road, Omanawa, 3173';

router.get('/depot-address', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT value FROM settings WHERE key = 'depot_address'`);
    const stored = typeof rows[0]?.value === 'string' ? rows[0].value.trim() : '';
    res.json({ address: stored || DEPOT_FALLBACK });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/depot-address', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const address = String(req.body?.address || '').trim();
  if (!address) return res.status(400).json({ error: 'Give it an address' });
  if (address.length > 300) return res.status(400).json({ error: 'That address is too long' });
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('depot_address', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify(address)]
    );
    res.json({ address });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── Who the supplier rings ──────────────────────────────────────────────────
//
// An order going into our own yard is nobody's in particular. Putting whoever
// raised it on the order means a supplier with a question rings a mobile that
// may be up a ladder, and a delivery nobody in the office knows about. So the
// name on a depot order is the office, with the office's own number, and the
// person who raised it is not a party to it.
//
// Lives beside the depot address because it answers the other half of the same
// question — where the truck goes, and who to ring when it gets there.
const OFFICE_NAME = 'Office';

// The number off the letterhead, until somebody saves a better one. A theme's
// contact details are a few free-text lines — a website, an email, a phone, a
// town — so the phone is the line that is mostly digits and is not an address
// anybody could email or click.
const phoneLineIn = text => String(text || '').split('\n')
  .map(l => l.trim())
  .filter(l => l && !l.includes('@') && !/https?:|www\./i.test(l))
  .find(l => (l.match(/\d/g) || []).length >= 7
    && !/[a-z]{4}/i.test(l.replace(/^(ph|tel|phone|mob|mobile)[\s.:]*/i, '')))
  || '';

// Day-before reminder emails to customers (services/jobReminders.js). Off
// until an admin turns it on.
router.get('/job-reminders', authenticate, requireRole('admin'), async (req, res) => {
  try { res.json(await require('../services/jobReminders').getSettings()); }
  catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/job-reminders', authenticate, requireRole('admin'), async (req, res) => {
  try { res.json(await require('../services/jobReminders').saveSettings(req.body || {})); }
  catch { res.status(500).json({ error: 'Server error' }); }
});

// A job's reminder emails: its visit days and which get one, and the office
// asking for one before a chosen day (Kyle, 26/12/2026).
router.get('/job-reminders/job/:jobId', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const jr = require('../services/jobReminders');
  try { res.json(await jr.jobReminderDays(req.params.jobId)); }
  catch (err) {
    if (err instanceof jr.ReminderError) return res.status(err.status).json({ error: err.message });
    console.error('[reminders] job days failed:', err.message); res.status(500).json({ error: 'Server error' });
  }
});

router.post('/job-reminders/job/:jobId', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const jr = require('../services/jobReminders');
  try { res.json(await jr.requestReminder(req.params.jobId, req.body?.date, req.user?.id)); }
  catch (err) {
    if (err instanceof jr.ReminderError) return res.status(err.status).json({ error: err.message });
    console.error('[reminders] request failed:', err.message); res.status(500).json({ error: 'Server error' });
  }
});

// A date the customer pencilled in online: its state on the job, and the
// office confirming it (services/bookingConfirm.js).
const bookingRoute = fn => async (req, res) => {
  const bc = require('../services/bookingConfirm');
  try { res.json(await fn(bc, req)); }
  catch (err) {
    if (err instanceof bc.ConfirmError) return res.status(err.status).json({ error: err.message });
    console.error('[booking] confirm route failed:', err.message); res.status(500).json({ error: 'Server error' });
  }
};
router.get('/booking-confirm/job/:jobId', authenticate, requireRole('admin', 'office'),
  bookingRoute((bc, req) => bc.jobStatus(req.params.jobId)));
router.post('/booking-confirm/job/:jobId/called', authenticate, requireRole('admin', 'office'),
  bookingRoute((bc, req) => bc.markCalled(req.params.jobId, req.user?.id)));
router.get('/booking-confirm/job/:jobId/draft', authenticate, requireRole('admin', 'office'),
  bookingRoute((bc, req) => bc.confirmationDraft(req.params.jobId, req.query, req.user?.id)));
router.post('/booking-confirm/job/:jobId/send', authenticate, requireRole('admin', 'office'),
  bookingRoute((bc, req) => bc.sendConfirmation(req.params.jobId, req.body || {}, req.user?.id)));

// Deposits, the booking link and the final invoice
// (services/quoteAcceptance.js): the default for jobs, off to start with.
// ── Card payments through Stripe (Kyle, 27/12/2026) ─────────────────────────
// services/stripePayments.js. The keys are server environment variables and
// never come back here, only whether they're set.
router.get('/card-payments', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const cards = require('../services/stripePayments');
    const proto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0];
    res.json({ ...(await cards.status()), webhook_url: `${proto}://${req.get('host')}/api/stripe/webhook` });
  } catch { res.status(500).json({ error: 'Server error' }); }
});
router.put('/card-payments', authenticate, requireRole('admin'), async (req, res) => {
  const cards = require('../services/stripePayments');
  try {
    await cards.saveSettings(req.body || {});
    const proto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0];
    res.json({ ...(await cards.status()), webhook_url: `${proto}://${req.get('host')}/api/stripe/webhook` });
  } catch (err) {
    if (err instanceof cards.CardError) return res.status(err.status).json({ error: err.message });
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/quote-acceptance', authenticate, requireRole('admin'), async (req, res) => {
  try { res.json(await require('../services/quoteAcceptance').getSettings()); }
  catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/quote-acceptance', authenticate, requireRole('admin'), async (req, res) => {
  const qa = require('../services/quoteAcceptance');
  try { res.json(await qa.saveSettings(req.body || {})); } catch (err) {
    if (err instanceof qa.SettingsError) return res.status(400).json({ error: err.message });
    res.status(500).json({ error: 'Server error' });
  }
});

// The same, for one job: { setting: true | false | null (the default), crew_size }.
router.get('/quote-acceptance/job/:jobId', authenticate, requireRole('admin', 'office'), async (req, res) => {
  try {
    const out = await require('../services/quoteAcceptance').jobSetting(req.params.jobId);
    return out ? res.json(out) : res.status(404).json({ error: 'Job not found' });
  } catch { res.status(500).json({ error: 'Server error' }); }
});
router.put('/quote-acceptance/job/:jobId', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const qa = require('../services/quoteAcceptance');
  try {
    const out = await qa.setJobSetting(req.params.jobId, req.body || {});
    return out ? res.json(out) : res.status(404).json({ error: 'Job not found' });
  } catch (err) {
    if (err instanceof qa.SettingsError) return res.status(400).json({ error: err.message });
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/office-contact', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT value FROM settings WHERE key = 'office_contact'`);
    const stored = rows[0]?.value && typeof rows[0].value === 'object' ? rows[0].value : {};
    if (String(stored.phone || '').trim()) {
      return res.json({
        name: String(stored.name || '').trim() || OFFICE_NAME,
        phone: String(stored.phone).trim(),
      });
    }
    const { rows: themes } = await pool.query(
      `SELECT contact_details FROM document_themes
        WHERE archived = false ORDER BY is_default DESC, created_at LIMIT 1`);
    res.json({
      name: String(stored.name || '').trim() || OFFICE_NAME,
      phone: phoneLineIn(themes[0]?.contact_details)
        .replace(/^(ph|tel|phone)[\s.:]*/i, '').trim(),
    });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/office-contact', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const name = String(req.body?.name || '').trim() || OFFICE_NAME;
  const phone = String(req.body?.phone || '').trim();
  if (!phone) return res.status(400).json({ error: 'Give it a phone number' });
  if (name.length > 80 || phone.length > 40) {
    return res.status(400).json({ error: 'That is too long for a name and a number' });
  }
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('office_contact', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify({ name, phone })]
    );
    res.json({ name, phone });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── How we build a paling fence ─────────────────────────────────────────────
//
// Post spacing, how deep they go, bags of concrete each, how many rails a
// height takes, what a paling covers, and which Price List item each part of
// the fence is. All of it is a decision the business makes rather than
// something the app should know, and all of it changes — a supplier swaps a
// paling, concrete goes up, somebody decides 1500 fences get three rails.
//
// So it lives here and is edited in Presenter Setup. The calculator reads it;
// nothing about how we build is written into the calculator itself.
router.get('/paling-fence', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT value FROM settings WHERE key = 'paling_fence_spec'`);
    res.json(rows[0]?.value || {});
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/paling-fence', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const spec = req.body;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return res.status(400).json({ error: 'Send the whole specification' });
  }
  // The numbers that would make a take-off nonsense rather than merely
  // unusual. Posts no distance apart is not a fence, and a paling covering
  // nothing is an infinite number of palings.
  const r = spec.rules || {};
  const positive = (v, name) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return `${name} has to be a number above zero`;
    return null;
  };
  const complaint = positive(r.maxSpacingMm, 'The most a post can be from the next one')
    || positive(r.palingCoverMm, 'What one paling covers')
    || positive(r.railLengthMm, 'The length a rail comes in')
    || positive(r.capLengthMm, 'The length a cap comes in');
  if (complaint) return res.status(400).json({ error: complaint });
  if (Number(r.embedmentMm) < 0 || Number(r.bagsPerPost) < 0) {
    return res.status(400).json({ error: 'Depth and bags cannot be less than nothing' });
  }
  if (!Array.isArray(spec.heights) || !spec.heights.length) {
    return res.status(400).json({ error: 'Keep at least one fence height' });
  }
  // Battens and slats (Kyle, 30/12/2026): the gaps offered are a list of
  // millimetres, and a slat fence's posts have to be some distance apart.
  for (const [key, name] of [['battenGapsMm', 'batten'], ['slatGapsMm', 'slat']]) {
    if (r[key] === undefined) continue;
    if (!Array.isArray(r[key]) || !r[key].length || r[key].length > 8
      || r[key].some(g => !Number.isFinite(Number(g)) || Number(g) < 0 || Number(g) > 500)) {
      return res.status(400).json({ error: `The ${name} gaps have to be a list of millimetres, from one to eight of them` });
    }
  }
  for (const [key, name] of [['slatMaxSpacingMm', 'The most a slat fence post can be from the next one'],
    ['battenWidthMm', 'A batten\'s width'], ['slatWidthMm', 'A slat\'s width'], ['slatLengthMm', 'The length a slat comes in']]) {
    if (r[key] === undefined || r[key] === null || r[key] === '') continue;
    const bad = positive(r[key], name);
    if (bad) return res.status(400).json({ error: bad });
  }
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('paling_fence_spec', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify(spec)]
    );
    res.json(spec);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── How we build a deck (Kyle, 29/12/2026) ─────────────────────────────────
//
// Joist and bearer sizes with how far each spans, pile spacing and depth,
// the decking types, and which Price List item each part is. Edited in
// Presenter Setup › Deck calculator; the calculator reads it.
router.get('/deck', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT value FROM settings WHERE key = 'deck_spec'`);
    res.json(rows[0]?.value || {});
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/deck', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const spec = req.body;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return res.status(400).json({ error: 'Send the whole specification' });
  }
  // What would make a take-off nonsense: a joist spanning nothing is an
  // infinite number of bearers, piles no distance apart an infinite number
  // of piles.
  const above = v => Number.isFinite(Number(v)) && Number(v) > 0;
  const r = spec.rules || {};
  if (!above(r.joistSpacingMm)) return res.status(400).json({ error: 'Joist spacing has to be above zero' });
  if (!above(r.maxPileSpacingMm)) return res.status(400).json({ error: 'Pile spacing has to be above zero' });
  // Kyle's rules from 30/12/2026: framing timber in sizes with the lengths
  // each comes in, one joist size, and the bearers the calculator chooses
  // between, each cut from one of those sizes.
  if (r.thickJoistSpacingMm !== undefined && !above(r.thickJoistSpacingMm)) {
    return res.status(400).json({ error: 'The joist spacing under thick decking has to be above zero' });
  }
  const timber = Array.isArray(spec.timber) ? spec.timber : [];
  if (!timber.length) return res.status(400).json({ error: 'Keep at least one framing timber size' });
  if (timber.some(t => !String(t?.size || '').trim() || !above(t?.depthMm) || !above(t?.widthMm))) {
    return res.status(400).json({ error: 'Every timber size needs a name, a depth and a width' });
  }
  const sizes = new Set(timber.map(t => String(t.size).trim()));
  if (!spec.joist || !sizes.has(String(spec.joist.size || '').trim()) || !above(spec.joist.maxSpanMm)) {
    return res.status(400).json({ error: 'The joist needs a timber size from the list and how far it can span' });
  }
  if (!Array.isArray(spec.bearers) || !spec.bearers.length) return res.status(400).json({ error: 'Keep at least one bearer' });
  if (spec.bearers.some(b => !sizes.has(String(b?.size || '').trim()) || !above(b?.maxSpanMm))) {
    return res.status(400).json({ error: 'Every bearer needs a timber size from the list and how far apart its piles can go' });
  }
  if (!Array.isArray(spec.boards) || !spec.boards.length) return res.status(400).json({ error: 'Keep at least one kind of decking' });
  if (spec.boards.some(b => !above(b?.widthMm) || !above(b?.lengthMm))) {
    return res.status(400).json({ error: 'Every decking needs a board width and a length' });
  }
  if (!Array.isArray(spec.pile?.lengths) || !spec.pile.lengths.some(l => above(l?.mm))) {
    return res.status(400).json({ error: 'Keep at least one pile length' });
  }
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('deck_spec', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify(spec)]
    );
    res.json(spec);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── How we build a retaining wall (Kyle, 30/12/2026) ───────────────────────
//
// Which post for which height and how far apart (by height, Kyle 31/12),
// how deep posts go, the rails, top caps and drainage, labour and extras, and
// which Price List item each part is. Edited in Presenter Setup › Retaining Wall Calculator.
router.get('/retaining-wall', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT value FROM settings WHERE key = 'retaining_wall_spec'`);
    res.json(rows[0]?.value || {});
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/retaining-wall', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const spec = req.body;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return res.status(400).json({ error: 'Send the whole specification' });
  }
  // What would make a take-off nonsense: posts no distance apart, rails
  // covering no height, a post with no length to buy.
  const above = v => Number.isFinite(Number(v)) && Number(v) > 0;
  const r = spec.rules || {};
  if (!above(r.embedPerHeight)) return res.status(400).json({ error: 'How far posts go into the ground has to be above zero' });
  if (!above(r.railDepthMm)) return res.status(400).json({ error: 'How much height each rail covers has to be above zero' });
  if (!above(r.consentOverMm)) return res.status(400).json({ error: 'The height to warn about consent over has to be above zero' });
  const posts = Array.isArray(spec.posts) ? spec.posts : [];
  if (!posts.length) return res.status(400).json({ error: 'Keep at least one post' });
  if (posts.some(p => !String(p?.label || '').trim() || !above(p?.upToMm))) {
    return res.status(400).json({ error: 'Every post needs a name and the height it\u2019s for' });
  }
  // Post centres go by the wall's height (Kyle, 31/12/2026).
  const spacing = Array.isArray(spec.spacing) ? spec.spacing : [];
  if (!spacing.length || spacing.some(b => !above(b?.upToMm) || !above(b?.mm))) {
    return res.status(400).json({ error: 'Every post centre needs the height it\u2019s for and a distance' });
  }
  if (spec.caps !== undefined && (!Array.isArray(spec.caps)
    || spec.caps.some(c => !above(c?.widthMm) || !Array.isArray(c?.lengths) || !c.lengths.some(l => above(l?.mm))))) {
    return res.status(400).json({ error: 'Every top cap needs a width and at least one length' });
  }
  if (posts.some(p => !Array.isArray(p.lengths) || !p.lengths.some(l => above(l?.mm)))) {
    return res.status(400).json({ error: 'Every post needs at least one length' });
  }
  if (!Array.isArray(spec.rail?.lengths) || !spec.rail.lengths.some(l => above(l?.mm))) {
    return res.status(400).json({ error: 'Keep at least one rail length' });
  }
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('retaining_wall_spec', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify(spec)]
    );
    res.json(spec);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── Google Maps (Kyle, 28/12/2026) ──────────────────────────────────────────
//
// In place of OpenStreetMap for address search, the map and the online fence
// calculator's satellite view, once a key is pasted in Settings › Integrations.
// It is a browser key (restricted in Google to the app's and website's
// addresses), so it is handed to the signed-in app as it is; with none set,
// everything carries on with OpenStreetMap.
router.get('/maps', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT value FROM settings WHERE key = 'google_maps'`);
    const key = rows[0]?.value?.apiKey || null;
    res.json({ provider: key ? 'google' : 'openstreetmap', apiKey: key });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/maps', authenticate, requireRole('admin'), async (req, res) => {
  const key = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
  // Google's browser keys are 39 characters starting AIza; anything else is
  // a paste of the wrong thing.
  if (key && !/^AIza[0-9A-Za-z_-]{35}$/.test(key)) {
    return res.status(400).json({ error: 'That does not look like a Google Maps API key (they start with AIza)' });
  }
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('google_maps', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify({ apiKey: key || null })]);
    res.json({ provider: key ? 'google' : 'openstreetmap', apiKey: key || null });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── What goes on a heat pump install ────────────────────────────────────────
//
// Same arrangement as the fence: the parts, how many of each, which Price List
// item they are and what the mounting options add. The calculator reads it;
// nothing about how we install is written into the calculator itself.
router.get('/heatpump-install', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT value FROM settings WHERE key = 'heatpump_install_spec'`);
    res.json(rows[0]?.value || {});
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/heatpump-install', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const spec = req.body;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return res.status(400).json({ error: 'Send the whole specification' });
  }
  // The numbers that would make a take-off nonsense rather than merely
  // unusual. Trunking that comes in no length is an infinite number of
  // lengths, and a run of no metres buys no pipe.
  const r = spec.rules || {};
  const positive = (v, name) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return `${name} has to be a number above zero`;
    return null;
  };
  const complaint = positive(r.minPipeMetres, 'The least pipe an install takes')
    || positive(r.minCableMetres, 'The least cable an install takes')
    || positive(r.trunkingLengthM, 'The length trunking comes in');
  if (complaint) return res.status(400).json({ error: complaint });
  if (!Array.isArray(spec.mounts) || !spec.mounts.length) {
    return res.status(400).json({ error: 'Keep at least one thing to install the outdoor unit on' });
  }
  // How far the trunking stops short of the pipe. Zero is a real answer —
  // trunking the whole run — but more than the run itself is not.
  if (spec.rules?.trunkingLessThanPipeM !== undefined
    && spec.rules.trunkingLessThanPipeM !== null
    && spec.rules.trunkingLessThanPipeM !== '') {
    const less = Number(spec.rules.trunkingLessThanPipeM);
    if (!Number.isFinite(less) || less < 0) {
      return res.status(400).json({ error: 'Trunking cannot run a negative amount less than the pipe' });
    }
  }
  // The roll a pipe size comes on. Zero means the product is priced by the
  // metre after all; a negative roll would price pipe as a credit.
  for (const ps of Array.isArray(spec.pipeSizes) ? spec.pipeSizes : []) {
    if (ps?.rollMetres === undefined || ps.rollMetres === null || ps.rollMetres === '') continue;
    const roll = Number(ps.rollMetres);
    if (!Number.isFinite(roll) || roll < 0) {
      return res.status(400).json({ error: 'A roll of pipe cannot be less than nothing long' });
    }
  }
  // An isolator that covers no amps would be chosen for every unit, because
  // the smallest one that covers the draw is the one quoted.
  for (const iso of Array.isArray(spec.isolators) ? spec.isolators : []) {
    const amps = Number(iso?.maxAmps);
    if (!Number.isFinite(amps) || amps <= 0) {
      return res.status(400).json({ error: 'Every isolator has to cover a number of amps above zero' });
    }
  }
  // A part that goes on an install no number of times is a line nobody can
  // order against.
  const parts = [
    ...(Array.isArray(spec.components) ? spec.components : []),
    ...(Array.isArray(spec.mounts) ? spec.mounts : []).flatMap(m => (Array.isArray(m?.parts) ? m.parts : [])),
  ];
  for (const part of parts) {
    if (part?.qty === undefined || part.qty === null || part.qty === '') continue;
    const n = Number(part.qty);
    if (!Number.isFinite(n) || n < 0) {
      return res.status(400).json({ error: 'How many of a part goes on cannot be less than nothing' });
    }
  }
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('heatpump_install_spec', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify(spec)]
    );
    res.json(spec);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.get('/timesheet-grace', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT value FROM settings WHERE key = 'timesheet_grace_minutes'`);
    const set = Number(rows[0]?.value);
    res.json({ minutes: Number.isFinite(set) && set >= 0 ? set : DEFAULT_GRACE });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/timesheet-grace', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const minutes = Number(req.body?.minutes);
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 240) {
    return res.status(400).json({ error: 'Give it a number of minutes between 0 and 240' });
  }
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('timesheet_grace_minutes', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify(Math.round(minutes))]
    );
    res.json({ minutes: Math.round(minutes) });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── What a month is supposed to be worth ────────────────────────────────────
//
// Two figures, both monthly and both excluding GST. Budget is the month that
// has to be covered — wages, the yard, the vans, the accountant. Target is the
// month worth having. They are what turns a number on the diary into an
// answer: $74,255 booked means nothing until somebody says what $74,255 was
// meant to be.
//
// Deliberately one pair rather than a figure per month. A budget that has to
// be filled in twelve times is one nobody fills in, and a business that wants
// December to read differently from February can say so when that is a real
// problem rather than now.
//
// Admin only, both ways. What the business has to earn to stay open is the
// same class of fact as what it has been paid.
const NO_TARGETS = { budget_cents: null, target_cents: null };

function readTargets(value) {
  const whole = n => (Number.isFinite(n) && n > 0 ? Math.round(n) : null);
  return {
    budget_cents: whole(Number(value?.budget_cents)),
    target_cents: whole(Number(value?.target_cents)),
  };
}

router.get('/revenue-targets', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT value FROM settings WHERE key = 'revenue_targets'`);
    res.json(rows[0]?.value ? readTargets(rows[0].value) : NO_TARGETS);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/revenue-targets', authenticate, requireRole('admin'), async (req, res) => {
  const next = readTargets(req.body);
  // Either both or neither. One on its own cannot colour anything — a target
  // with no budget has no red, a budget with no target has no green — and a
  // half-set pair would quietly show the diary as amber all year.
  const set = [next.budget_cents, next.target_cents].filter(v => v != null).length;
  if (set === 1) {
    return res.status(400).json({
      error: 'Set both the budget and the target, or clear both. One on its own'
        + ' cannot tell a good month from a bad one.',
    });
  }
  if (set === 2 && next.target_cents < next.budget_cents) {
    return res.status(400).json({
      error: 'The target is what a good month looks like, so it has to be at'
        + ' least the budget — the month that merely has to be covered.',
    });
  }
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('revenue_targets', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify(next)]
    );
    res.json(next);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── When the yard is shut ───────────────────────────────────────────────────
//
// Public holidays are worked out from the rules and need nobody's help. This
// is the rest of it: the fortnight over Christmas, the day everyone is at a
// funeral, the week the yard is being re-concreted. They come off the working
// days a month is spread across, so a December the business is closed for
// half of is read as a short month rather than a bad one.
//
// Stored as ranges rather than single days, because that is how a shutdown is
// actually decided — "we're closed from the 24th to the 5th", not thirteen
// separate entries. A range is kept whole so it can be read back and edited
// as the one decision it was.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function readClosures(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(c => DATE_ONLY.test(c?.from || '') && DATE_ONLY.test(c?.to || '') && c.to >= c.from)
    .map(c => ({
      id: String(c.id || '').slice(0, 40) || Math.random().toString(36).slice(2, 10),
      from: c.from,
      to: c.to,
      note: String(c.note || '').slice(0, 120),
    }))
    .sort((a, b) => (a.from < b.from ? -1 : 1));
}

router.get('/business-closures', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT value FROM settings WHERE key = 'business_closures'`);
    res.json(readClosures(rows[0]?.value));
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/business-closures', authenticate, requireRole('admin'), async (req, res) => {
  const sent = Array.isArray(req.body) ? req.body : req.body?.closures;
  if (!Array.isArray(sent)) {
    return res.status(400).json({ error: 'Send the list of closures.' });
  }
  // Said rather than silently dropped. A date typed the wrong way round, or a
  // range running backwards, would otherwise vanish on save and leave a month
  // quietly counting days the yard is shut for.
  const bad = sent.find(c =>
    !DATE_ONLY.test(c?.from || '') || !DATE_ONLY.test(c?.to || '') || c.to < c.from);
  if (bad) {
    return res.status(400).json({
      error: 'Each closure needs a first and last day, with the last on or after the first.',
    });
  }
  if (sent.length > 100) {
    return res.status(400).json({ error: 'That is more closures than a calendar can hold.' });
  }
  const next = readClosures(sent);
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('business_closures', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify(next)]
    );
    res.json(next);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// The rates this person may log time against — which is not the same list as
// the one above. That one is the configuration and belongs to whoever sets
// the rates up; this one is what a picker should offer, and offering an
// Operations user the Admin rate is how a job ends up charged wrong.
router.get('/billing-rates/available', authenticate, async (req, res) => {
  try {
    const [{ rows: setting }, { rows: me }] = await Promise.all([
      pool.query(`SELECT value FROM settings WHERE key='billing_rates'`),
      pool.query('SELECT billing_rate_ids FROM users WHERE id = $1', [req.user.id]),
    ]);
    const all = Array.isArray(setting[0]?.value) ? setting[0].value : DEFAULT_BILLING_RATES;
    const allowed = me[0]?.billing_rate_ids;
    // Nothing set means everything, so turning this on is not the day the
    // whole team cannot log time.
    if (!Array.isArray(allowed) || allowed.length === 0) return res.json(all);
    const may = new Set(allowed);
    res.json(all.filter(r => may.has(r.id)));
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.get('/billing-rates', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT value FROM settings WHERE key='billing_rates'`);
    res.json(rows[0]?.value || DEFAULT_BILLING_RATES);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/billing-rates', authenticate, requireRole('admin', 'office'), async (req, res) => {
  try {
    const rates = req.body;
    if (!Array.isArray(rates)) return res.status(400).json({ error: 'Array required' });
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('billing_rates', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=NOW()`,
      [JSON.stringify(rates)]
    );
    res.json(rates);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── Proposal templates ───────────────────────────────────────────────────
// The standing set of labour lines (and products) a new proposal starts from.
// Admin only, matching the proposal editor itself — these carry cost rates.
const proposalCtl = require('../controllers/proposalController');
router.get('/proposal-templates', authenticate, requireRole('admin'), proposalCtl.listTemplates);
router.post('/proposal-templates', authenticate, requireRole('admin'), proposalCtl.createTemplate);
router.put('/proposal-templates/:templateId', authenticate, requireRole('admin'), proposalCtl.updateTemplate);
router.delete('/proposal-templates/:templateId', authenticate, requireDeleter, proposalCtl.removeTemplate);

// Integrations (reserved for future API keys)
router.get('/integrations', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT value FROM settings WHERE key='integrations'`);
    res.json(rows[0]?.value || {});
  } catch { res.status(500).json({ error: 'Server error' }); }
});

router.put('/integrations', authenticate, requireRole('admin'), async (req, res) => {
  try {
    await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('integrations', $1, NOW())
       ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=NOW()`,
      [JSON.stringify(req.body)]
    );
    res.json(req.body);
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// The number the app's next invoice will get (INV-0042 → 42). Invoices go to
// Xero under the app's number, and Xero won't take a number it already has,
// such as one Tradify used, so it can be moved on past those. Only forward.
async function nextInvoiceNumber() {
  const { rows: [r] } = await pool.query(
    `SELECT GREATEST(
       (SELECT CASE WHEN is_called THEN last_value + 1 ELSE last_value END FROM invoices_invoice_number_seq),
       COALESCE((SELECT MAX(invoice_number) + 1 FROM invoices), 1)) AS next`);
  return Number(r.next);
}

// Xero connection status — never returns the stored access/refresh tokens.
router.get('/xero', authenticate, requireRole('admin', 'office'), async (req, res) => {
  try {
    const conn = await getXeroConnection();
    res.json({
      connected: !!conn,
      tenant_name: conn?.tenantName || null,
      connected_at: conn?.connectedAt || null,
      default_account_code: conn?.defaultAccountCode || null,
      default_tax_type: conn?.defaultTaxType || null,
      // Supplier bills (services/xeroBills.js).
      default_expense_account_code: conn?.defaultExpenseAccountCode || null,
      default_purchase_tax_type: conn?.defaultPurchaseTaxType || null,
      bill_status: conn?.billStatus === 'DRAFT' ? 'DRAFT' : 'AUTHORISED',
      next_invoice_number: await nextInvoiceNumber(),
    });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
});

router.put('/xero', authenticate, requireRole('admin'), async (req, res) => {
  const { default_account_code, default_tax_type } = req.body;
  try {
    const conn = await getXeroConnection();
    if (!conn) return res.status(400).json({ error: 'Xero is not connected' });
    if (req.body.next_invoice_number != null && req.body.next_invoice_number !== '') {
      const wanted = Number(req.body.next_invoice_number);
      const current = await nextInvoiceNumber();
      if (!Number.isInteger(wanted) || wanted < 1 || wanted > 99999999) return res.status(400).json({ error: 'Next invoice number must be a whole number' });
      if (wanted < current) {
        return res.status(400).json({ error: `Next invoice number can only go up: numbers up to INV-${String(current - 1).padStart(4, '0')} are already used.` });
      }
      if (wanted > current) await pool.query(`SELECT setval('invoices_invoice_number_seq', $1, true)`, [wanted - 1]);
    }
    const partial = { defaultAccountCode: default_account_code, defaultTaxType: default_tax_type };
    // Bill settings, only when sent, so an older page saving the sales
    // defaults can't clear them.
    if ('default_expense_account_code' in req.body) partial.defaultExpenseAccountCode = req.body.default_expense_account_code || null;
    if ('default_purchase_tax_type' in req.body) partial.defaultPurchaseTaxType = req.body.default_purchase_tax_type || null;
    if ('bill_status' in req.body) partial.billStatus = req.body.bill_status === 'DRAFT' ? 'DRAFT' : 'AUTHORISED';
    const updated = await saveXeroConnection(partial);
    res.json({
      default_account_code: updated.defaultAccountCode, default_tax_type: updated.defaultTaxType,
      default_expense_account_code: updated.defaultExpenseAccountCode || null,
      default_purchase_tax_type: updated.defaultPurchaseTaxType || null,
      bill_status: updated.billStatus === 'DRAFT' ? 'DRAFT' : 'AUTHORISED',
      next_invoice_number: await nextInvoiceNumber(),
    });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Server error' }); }
});

module.exports = router;
