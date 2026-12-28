const express = require('express');
const router = express.Router();
const c = require('../controllers/jobController');
const { importTradify, backfillTradifyTime } = require('../controllers/importController');
const { authenticate, requireRole, authenticateAutomation, requireDeleter } = require('../middleware/auth');
const { hideCostsFrom, requireCosts } = require('../utils/money');
const arcsite = require('../utils/arcsite');
const { normaliseImageDataUrl, normaliseFilename } = require('../utils/normaliseUpload');
const { htmlToText } = require('../utils/sanitizeHtml');
const fileStore = require('../services/fileStore');
const supplierMemory = require('../services/supplierMemory');
const priceListIntake = require('../services/priceListIntake');
const subcontractors = require('../services/subcontractors');

// Automation endpoint — accepts X-API-Key or user JWT
router.get('/by-number/:number', authenticateAutomation, async (req, res) => {
  try {
    const pool = require('../db/pool');
    // Strip optional "JB" prefix and leading zeros to get the integer
    const num = parseInt(req.params.number.replace(/^[A-Za-z]+0*/,''), 10);
    if (isNaN(num)) return res.status(400).json({ error: 'Invalid job number' });
    // Match either the new sequential job_number (integer) or the original
    // Tradify external_ref (stored as e.g. "JB00867")
    const rawRef = req.params.number.toUpperCase();
    const { rows } = await pool.query(
      `SELECT j.id, j.job_number, j.description AS title, j.status,
              c.name AS customer_name
       FROM jobs j LEFT JOIN customers c ON c.id = j.customer_id
       WHERE j.job_number = $1 OR j.external_ref = $2`,
      [num, rawRef]
    );
    if (!rows[0]) return res.status(404).json({ error: `No job found with number ${req.params.number}` });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Automation: post cost items + PDF to a job (accepts X-API-Key or user JWT).
// Must be declared before router.use(authenticate) so the global middleware
// doesn't block API-key requests before authenticateAutomation can check them.
//
// Deliberately NOT admin-only, unlike the edit and delete below. This is how a
// receipt gets onto a job at all: the Gmail processor posts emailed invoices
// with the key, and a tech standing at a trade counter photographs the docket
// on the Costs tab. Recording what we paid is not the same act as changing or
// erasing the figure afterwards, and shutting this would have left paper
// receipts with nowhere to go but somebody's glovebox.
router.post('/:id/costs', authenticateAutomation, async (req, res) => {
  const { items, document_base64, mime_type, gst_treatment,
          invoice_number, invoice_date, document_type,
          supplier_gst_number, supplier_read_as } = req.body;
  if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'items required' });
  try {
    // Who the app already knows this to be, rather than whatever the caller
    // read off the page.
    //
    // The review screen resolves this before it posts, so for a person
    // uploading an invoice it changes nothing. The automation does not: it
    // posts what its own scan read, and a GST number entered in Settings
    // should name the document the moment it lands rather than waiting for
    // somebody to notice it sitting under "Supplier not read".
    const readAs = String(req.body?.supplier || '').trim() || null;
    const known = await supplierMemory
      .resolve({ supplier: readAs, gstNumber: supplier_gst_number })
      .catch(() => null);
    const supplier = known || readAs;
    // Whose invoice this is decides both where the costs appear and whether
    // its lines may reach the price list, so it is settled once, up front.
    const costKind = await subcontractors.kindFor({ supplier, gstNumber: supplier_gst_number });
    let scanId = null;
    if (document_base64) {
      const stored = await fileStore.storeDataUrl({
        prefix: `cost-scans/${req.params.id}`, filename: 'invoice', dataUrl: document_base64,
      });
      const { rows: [scan] } = await pool.query(
        `INSERT INTO job_cost_scans (job_id, document_base64, mime_type, gst_treatment, status,
                                     storage_key, size_bytes, supplier, invoice_number, invoice_date,
                                     document_type, supplier_gst_number, cost_kind, due_date,
                                     document_total, total_incl_gst)
         VALUES ($1,$2,$3,$4,'matched',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [req.params.id, stored ? null : document_base64, mime_type || 'image/jpeg',
         gst_treatment || 'exclusive', stored?.key || null, stored?.size || null,
         supplier?.trim() || null, invoice_number?.trim() || null,
         // A date the scanner couldn't read is left null rather than guessed —
         // the upload date is already recorded separately.
         /^\d{4}-\d{2}-\d{2}$/.test(String(invoice_date || '')) ? invoice_date : null,
         document_type === 'credit_note' ? 'credit_note' : 'invoice',
         supplier_gst_number?.trim() || null, costKind,
         // When the bill is due, as printed; the Xero bill is due then.
         /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.due_date || '')) ? req.body.due_date : null,
         // The document's totals as the scan read them, to check its lines
         // against before it goes to Xero by itself (services/billAutoSend.js).
         Number.isFinite(parseFloat(req.body?.document_total)) ? parseFloat(req.body.document_total) : null,
         Number.isFinite(parseFloat(req.body?.total_incl_gst)) ? parseFloat(req.body.total_incl_gst) : null]
      );
      scanId = scan.id;
      // Whatever name was confirmed on the review screen is the right one for
      // this document, so it is remembered against the GST number printed on
      // it — and against what the scan read, where that was something else.
      // The next document from this supplier then comes in named, even when
      // the name only ever appears as a logo.
      // readAs falls back to what this caller read, since the automation does
      // not send it separately — and a name resolved to something else is
      // exactly the pair worth remembering.
      await supplierMemory.learn({
        supplier, gstNumber: supplier_gst_number, readAs: supplier_read_as || readAs,
      });
    }
    const inserted = [];
    for (let i = 0; i < items.length; i++) {
      const { description, sku, quantity, unit_price } = items[i];
      const { rows: [row] } = await pool.query(
        `INSERT INTO job_costs (job_id, scan_id, description, sku, quantity, unit_price, sort_order, cost_kind)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [req.params.id, scanId, description, sku || null, quantity || 1, Math.round((unit_price || 0) * 100), i, costKind]
      );
      inserted.push(row);
    }
    // Anything on this invoice the price list has never heard of goes onto it,
    // so the next person to quote the same bracket has a price to look up.
    // After the costs are written, and never allowed to undo them.
    const added = await priceListIntake.intake({
      lines: items.map(i => ({
        description: i.description, sku: i.sku,
        cost_cents: Math.round(Number(i.unit_price || 0) * 100),
      })),
      supplier,
      documentType: document_type === 'credit_note' ? 'credit_note' : 'invoice',
      costKind,
    });
    // To Xero by itself if its lines add up to the document's total.
    if (scanId) require('../services/billAutoSend').kick(scanId);
    res.status(201).json({ items: inserted, scan_id: scanId, price_list: added });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// The customer's copy of a job's service report, opened from a link in an
// email. Declared before the global authenticate below, the same way the public
// quote routes are: the token IS the authentication, and it is only minted when
// someone in the office decides to share the job.
const publicServiceReport = require('../controllers/serviceReportController');
router.get('/service-report/public/:token', publicServiceReport.publicGet);
router.get('/service-report/public/:token/pdf', publicServiceReport.publicPdf);
// A photo off the job's completed post-install forms. The id names where the
// photo sits rather than where it is stored, and the controller re-proves it
// belongs to this token's job before sending anything.
router.get('/service-report/public/:token/photo/:photoId', publicServiceReport.publicPhoto);

// A subcontractor's copy of the work programme, on the same terms: the token is the
// authentication, it is only minted when the office makes a share, and it
// reaches nothing beyond the files and days that share was given.
const publicWorkProgramme = require('../controllers/workProgrammeController');
router.get('/work-programme/public/:token', publicWorkProgramme.publicGet);
router.get('/work-programme/public/:token/pdf', publicWorkProgramme.publicPdf);
router.get('/work-programme/public/:token/file/:attachmentId', publicWorkProgramme.publicFile);

router.use(authenticate);

// Geocode an address using Nominatim (OpenStreetMap) — free, no API key required
router.post('/geocode', requireRole('admin', 'office'), async (req, res) => {
  const { address, site_id, job_id } = req.body;
  if (!address) return res.status(400).json({ error: 'address required' });
  // Kept where the Map reads it, so an address is only ever looked up once:
  // on the customer site, or on the job itself when its address was typed
  // on the job with no site (those were looked up again on every visit).
  const keep = async (pool, lat, lng) => {
    if (site_id) await pool.query('UPDATE customer_sites SET lat=$1, lng=$2 WHERE id=$3', [lat, lng, site_id]);
    else if (job_id) await pool.query('UPDATE jobs SET site_lat=$1, site_lng=$2 WHERE id=$3 AND site_id IS NULL', [lat, lng, job_id]);
  };
  // Found already, by Google in the browser once a Maps key is set (Kyle,
  // 28/12/2026): just kept. Only a point in or around New Zealand is taken.
  const given = { lat: Number(req.body.lat), lng: Number(req.body.lng) };
  if (req.body.lat != null && req.body.lng != null && Number.isFinite(given.lat) && Number.isFinite(given.lng)
    && given.lat > -53 && given.lat < -28 && given.lng > 160 && given.lng < 180) {
    try {
      const pool = require('../db/pool');
      await keep(pool, given.lat, given.lng);
      return res.json({ lat: given.lat, lng: given.lng, formatted: address });
    } catch (err) { console.error(err); return res.status(500).json({ error: 'Geocode failed' }); }
  }
  try {
    const pool = require('../db/pool');
    const https = require('https');
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(address)}&format=json&limit=1&countrycodes=nz`;
    const data = await new Promise((resolve, reject) => {
      https.get(url, {
        headers: { 'User-Agent': 'DekkerGroupApp/1.0 (kyle@dekkergroup.co.nz)' }
      }, r => {
        let body = '';
        r.on('data', d => body += d);
        r.on('end', () => resolve(JSON.parse(body)));
      }).on('error', reject);
    });
    if (!data[0]) return res.status(404).json({ error: 'Address not found' });
    const lat = parseFloat(data[0].lat);
    const lng = parseFloat(data[0].lon);
    await keep(pool, lat, lng);
    res.json({ lat, lng, formatted: data[0].display_name });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Geocode failed' }); }
});

// Bulk import jobs from a Tradify CSV export (admin only)
router.post('/import/tradify', requireRole('admin'), importTradify);
// Converts jobs.time_log into timesheet entries for jobs imported before the
// importer did that itself. ?dryRun=true reports without writing.
router.post('/import/tradify-time', requireRole('admin'), backfillTradifyTime);

// The sweep runs hourly on its own. This is here so it can be run on demand
// rather than waiting an hour to see whether it does what was intended, and so
// a run can be forced after the pipeline's statuses are renamed.
router.post('/maintenance/site-visit-sweep', requireRole('admin'), async (req, res) => {
  try {
    const result = await require('../services/siteVisitSweep').runSiteVisitSweep();
    res.json({
      moved: result.moved.map(j => j.job_number),
      count: result.moved.length,
      skipped: result.skipped || null,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/', c.list);
router.post('/', requireRole('admin', 'office'), c.create);
// Must stay above '/:id' or it gets read as a job id.
router.get('/notify-targets', c.getNotifyTargets);
router.get('/:id', c.get);
router.put('/:id', requireRole('admin'), c.update);
router.patch('/:id/status', requireRole('admin', 'office'), c.updateStatus);
router.post('/:id/copy', requireRole('admin', 'office'), c.copy);
router.delete('/:id', requireDeleter, c.remove);

// Hours on this job broken down by billing rate, and — for admins — what they
// cost and can be charged for. Scoped the same way the timesheet list is, so
// the totals match the entries the caller can actually see.
router.get('/:id/time-summary', require('../controllers/timesheetController').jobSummary);

// Line items
router.put('/:id/line-items', requireRole('admin', 'office'), c.updateLineItems);

// Turning costs and hours into things you can charge for, and those into an
// invoice. Same permissions as editing the line items they end up in.
const billing = require('../controllers/jobBillingController');
router.get('/:id/billable', requireRole('admin', 'office'), billing.listBillable);
router.post('/:id/line-items/from-costs-and-time', requireRole('admin', 'office'), billing.addToLineItems);
router.post('/:id/invoice', requireRole('admin', 'office'), billing.createInvoiceFromLineItems);

// What has to be ordered for the job, and getting it ordered. Office level:
// this is the ordering desk, not a commercial decision — no cost prices appear
// anywhere on it.
const jobMaterials = require('../controllers/materialsController');
router.get('/:id/materials', requireRole('admin', 'office'), jobMaterials.list);
router.post('/:id/materials/regenerate', requireRole('admin', 'office'), jobMaterials.regenerate);
router.post('/:id/materials', requireRole('admin', 'office'), jobMaterials.addItem);
// Before :materialId, or "pickup" is read as the id of a material and the
// assignment goes nowhere.
router.put('/:id/materials/pickup', requireRole('admin', 'office'), jobMaterials.assignPickup);
router.put('/:id/materials/:materialId', requireRole('admin', 'office'), jobMaterials.updateItem);
router.delete('/:id/materials/:materialId', requireDeleter, jobMaterials.removeItem);
router.post('/:id/materials/order/preview', requireRole('admin', 'office'), jobMaterials.previewOrder);
// Sending goes to a supplier under the company's name, so it is the one step
// here that is narrower than reading the list.
router.post('/:id/materials/order', requireRole('admin'), jobMaterials.createOrder);
// Undoing one. Admin only: the email has already gone, so putting the record
// straight is a decision about what the job now says happened.
router.post('/:id/materials/orders/:orderId/undo', requireRole('admin'), jobMaterials.undoOrder);

// The live service report: scope of works, hours clocked, materials, totals.
// Anyone who can act on the job can read it — everything on it is charge-out,
// and the cost-and-margin block the controller adds for admin is the only part
// that isn't. Minting and pulling the customer's link is a narrower decision.
const serviceReport = require('../controllers/serviceReportController');
router.get('/:id/service-report', requireRole('admin', 'office'), serviceReport.get);
router.get('/:id/service-report/pdf', requireRole('admin', 'office'), serviceReport.downloadPdf);
router.get('/:id/service-report/photo/:photoId', requireRole('admin', 'office'), serviceReport.photo);
router.post('/:id/service-report/share', requireRole('admin', 'office'), serviceReport.share);
router.delete('/:id/service-report/share', requireRole('admin', 'office'), serviceReport.unshare);
// What the customer pays over the supplier price is a commercial decision, and
// so is the rate their hours and travel are charged at.
router.put('/:id/service-report/markup', requireRole('admin'), serviceReport.setMarkup);
router.put('/:id/service-report/rates', requireRole('admin'), serviceReport.setRates);
// And the rate for one person on this job, which overrides the job's own — the
// installer who rode in the sparky's van and is not charged for the trip.
router.put('/:id/service-report/rates/:userId', requireRole('admin'), serviceReport.setPersonRates);

// Priced proposals — one per scope of work on the job. Cost prices, markup and
// margin are all in here, so admin only for now.
const proposals = require('../controllers/proposalController');
router.get('/:id/proposals', requireRole('admin'), proposals.list);
router.post('/:id/proposals', requireRole('admin'), proposals.create);
router.put('/:id/proposals/:proposalId', requireRole('admin'), proposals.update);
router.delete('/:id/proposals/:proposalId', requireDeleter, proposals.remove);
// Proposals are how a price is worked out; a quote is what the customer gets.
router.post('/:id/proposals/to-quote', requireRole('admin'), proposals.createQuote);

// Notes
router.get('/:id/notes', c.listNotes);
router.post('/:id/notes', c.createNote);
// No requireRole — the controller restricts editing to the note's own author,
// which includes field techs editing what they wrote on site.
router.put('/:id/notes/:noteId', c.updateNote);
router.delete('/:id/notes/:noteId', requireDeleter, c.deleteNote);

// Op Form — completed by whoever's on site, so any authenticated team member can fill it in
router.get('/:id/op-form', c.getOpForm);
router.put('/:id/op-form', c.saveOpForm);

// Electrical Certificate of Compliance — anyone onsite can complete it; once
// it exists, editing is Admin-or-original-completer (checked in the
// controller since it depends on row ownership, not just role); deleting is
// Admin only.
router.get('/:id/quote-delivery', c.getQuoteDelivery);
// Admin-built forms attached to this job (the Electrical COC below is separate
// — it's a statutory certificate with its own table and PDF)
const jobForms = require('../controllers/jobFormController');
router.get('/:id/forms', jobForms.list);
router.post('/:id/forms', requireRole('admin', 'office'), jobForms.attach);
router.put('/:id/forms/:submissionId', jobForms.save);
router.get('/:id/forms/:submissionId/pdf', jobForms.downloadPdf);
// Not gated on a role here: the rule is about whose form it is, so the
// controller decides. A field tech can delete the form they filled in.
router.delete('/:id/forms/:submissionId', requireDeleter, jobForms.remove);

// The Work Programme — one PDF with everything a team member or subcontractor needs
// to work from, and nothing about what the job is worth. Generated, not filled
// in, so it has no submission row behind it.
const workProgramme = require('../controllers/workProgrammeController');
router.get('/:id/work-programme', workProgramme.preview);
router.get('/:id/work-programme/pdf', workProgramme.downloadPdf);
// One share is one person's copy: their own link, their own choice of files
// and days. Making and sending them reaches people outside the app, so those
// stay with the office; anyone on the job can still read and print one.
router.get('/:id/work-programme/shares', workProgramme.listShares);
router.post('/:id/work-programme/shares', requireRole('admin', 'office'), workProgramme.createShare);
router.get('/:id/work-programme/shares/:shareId', workProgramme.getSharePreview);
router.put('/:id/work-programme/shares/:shareId', requireRole('admin', 'office'), workProgramme.updateShare);
router.delete('/:id/work-programme/shares/:shareId', requireRole('admin', 'office'), workProgramme.revokeShare);
router.post('/:id/work-programme/shares/:shareId/email', requireRole('admin', 'office'), workProgramme.email);

router.get('/:id/electrical-coc', c.getElectricalCoc);
router.put('/:id/electrical-coc', c.saveElectricalCoc);
router.delete('/:id/electrical-coc', requireDeleter, c.deleteElectricalCoc);
router.get('/:id/electrical-coc/pdf', c.downloadElectricalCocPdf);
router.post('/:id/electrical-coc/email', c.emailElectricalCoc);

// Email customer from job
router.post('/:id/email', requireRole('admin', 'office'), async (req, res) => {
  try {
    const pool = require('../db/pool');
    const { sendMail } = require('../utils/email');
    const { logActivity } = require('../utils/activity');
    const { subject, body } = req.body;
    if (!subject || !body) return res.status(400).json({ error: 'subject and body are required' });
    const { rows: [job] } = await pool.query(
      `SELECT j.*, c.email AS customer_email, c.name AS customer_name
       FROM jobs j LEFT JOIN customers c ON c.id = j.customer_id WHERE j.id=$1`,
      [req.params.id]
    );
    if (!job) return res.status(404).json({ error: 'Job not found' });
    if (!job.customer_email) return res.status(400).json({ error: 'Customer has no email address' });
    await sendMail({ to: job.customer_email, subject, html: body.replace(/\n/g, '<br>'), text: body });
    await pool.query(
      `INSERT INTO email_log (customer_id, job_id, type, recipient) VALUES ($1,$2,'job_email',$3)`,
      [job.customer_id, job.id, job.customer_email]
    );
    await logActivity({ type: 'email_sent', entity_type: 'job', entity_id: job.id, user_id: req.user.id,
      message: `Email sent to ${job.customer_name} re Job #${job.job_number}` });
    res.json({ message: 'Email sent' });
  } catch (err) { console.error(err); res.status(500).json({ error: err.message || 'Failed to send email' }); }
});

// ── ArcSite integration ──────────────────────────────────────────────────────

function formatJobNumber(job) {
  if (job.external_ref) return job.external_ref;
  if (job.job_number != null && job.job_number !== '') return 'JB' + String(job.job_number).padStart(5, '0');
  return '';
}

// Push this job + its customer to ArcSite as a Project (creates on first call, updates thereafter)
router.post('/:id/arcsite-sync', requireRole('admin', 'office'), async (req, res) => {
  try {
    const pool = require('../db/pool');
    // site_address comes from the linked customer_sites row (matching how the
    // rest of the app resolves it) — the raw jobs.site_address column is only
    // ever populated by the Tradify CSV importer and is null otherwise.
    const { rows: [job] } = await pool.query(
      `SELECT j.*, s.address AS site_address
       FROM jobs j LEFT JOIN customer_sites s ON s.id = j.site_id
       WHERE j.id=$1`,
      [req.params.id]
    );
    if (!job) return res.status(404).json({ error: 'Job not found' });
    if (!job.customer_id) return res.status(400).json({ error: 'Job must have a customer before syncing to ArcSite' });

    const { rows: [customer] } = await pool.query('SELECT * FROM customers WHERE id=$1', [job.customer_id]);

    const jobNumber = formatJobNumber(job);
    const project = {
      name: job.site_address ? `${jobNumber} - ${job.site_address}` : (htmlToText(job.description) || `Job ${jobNumber}`),
      owner: process.env.ARCSITE_OWNER_EMAIL,
      job_number: jobNumber,
      customer: {
        name: customer?.name,
        phone: customer?.phone,
        second_phone: customer?.mobile,
        email: customer?.email,
        address: {
          street: customer?.address_street,
          city: customer?.address_city,
          state: customer?.address_region,
          zip_code: customer?.address_postcode,
        },
      },
      sales_rep: {
        name: req.user.name,
        email: req.user.email,
      },
    };

    let projectId = job.arcsite_project_id;
    let linkedExisting = false;

    if (!projectId) {
      let created = null;
      try {
        created = await arcsite.createOrUpdateProject(project, null);
      } catch (err) {
        // The project is already there — almost always because an earlier send
        // created it and the id never got saved on the job. Adopt it rather
        // than failing on every click from then on.
        if (!arcsite.isNameTakenError(err)) throw err;
        const existing = await arcsite.findProjectForJob({ name: project.name, jobNumber });
        if (!existing) throw err;
        projectId = existing.id;
        linkedExisting = true;
      }
      if (created) projectId = created.id;
      if (!projectId) throw new Error('ArcSite did not send back a project id');

      // Keep the id before doing anything else: losing it here is what leaves
      // a job unable to pull its drawing.
      await linkJobToArcsiteProject(pool, job, projectId);
      if (created) return res.json({ arcsite_project_id: projectId, name: created.name });
    }

    // An existing project: bring its customer details up to date. If that fails
    // just after adopting the project, the link itself is still good.
    try {
      const result = await arcsite.createOrUpdateProject(project, projectId);
      res.json({ arcsite_project_id: projectId, name: result?.name || project.name, linked: linkedExisting });
    } catch (err) {
      if (!linkedExisting) throw err;
      console.error('ArcSite update after linking failed:', err);
      res.json({ arcsite_project_id: projectId, name: project.name, linked: true });
    }
  } catch (err) {
    console.error('ArcSite sync failed:', err);
    res.status(err.status || 502).json({ error: err.message || 'Failed to sync with ArcSite' });
  }
});

async function linkJobToArcsiteProject(pool, job, projectId) {
  try {
    await queryRetryingDroppedConnection(pool,
      'UPDATE jobs SET arcsite_project_id=$1, updated_at=NOW() WHERE id=$2', [projectId, job.id]);
  } catch (err) {
    if (err.code !== '23505') throw err;
    const { rows: [other] } = await pool.query(
      'SELECT job_number, external_ref FROM jobs WHERE arcsite_project_id=$1', [projectId]);
    const e = new Error(`That ArcSite project is already linked to job ${other ? formatJobNumber(other) : 'another job'}`);
    e.status = 409;
    throw e;
  }
  job.arcsite_project_id = projectId;
}

// A job that was sent to ArcSite but lost its project id can still find it:
// ArcSite holds the job number on the project.
async function relinkArcsiteProject(pool, job) {
  const { rows: [site] } = await pool.query(
    'SELECT address FROM customer_sites WHERE id=$1', [job.site_id || null]);
  const jobNumber = formatJobNumber(job);
  const name = site?.address ? `${jobNumber} - ${site.address}` : null;
  const existing = await arcsite.findProjectForJob({ name, jobNumber });
  if (!existing) return null;
  await linkJobToArcsiteProject(pool, job, existing.id);
  return existing.id;
}

// With a bucket configured a drawing is just a file and its size stops being
// interesting — 50MB is a sanity check, not a real ceiling. Without one the
// bytes still go into the database as base64, where a big drawing is a very
// large single statement: a 17MB export took every connection down at once,
// which is Postgres restarting rather than a socket dropping. So the old limits
// still apply on that path, including swapping an oversized PNG for the PDF of
// the same drawing — these are vector drawings, so the PDF is usually far
// smaller than a rendered image of one.
const SOFT_DRAWING_BYTES = 4 * 1024 * 1024;
const MAX_DRAWING_DB_BYTES = 8 * 1024 * 1024;
const MAX_DRAWING_BYTES = 50 * 1024 * 1024;
// A floor plan as text is tens of kilobytes. This is a sanity check against a
// whole-site CAD export, not a limit anybody should ever meet.
const MAX_DXF_BYTES = 8 * 1024 * 1024;
const DXF_CONTENT_TYPE = 'application/dxf';

const asMb = bytes => `${(bytes / 1024 / 1024).toFixed(1)}MB`;

// A connection can be dropped between being handed out and being used — the far
// end closed it and the socket had no way to say so. That failure lands on the
// first query, so retrying it once on a fresh client is enough; a second
// failure is a real one and is left to the caller.
const DROPPED_CONNECTION = /Connection terminated|ECONNRESET|EPIPE|server closed the connection/i;

async function queryRetryingDroppedConnection(pool, text, params) {
  try {
    return await pool.query(text, params);
  } catch (err) {
    if (!DROPPED_CONNECTION.test(err.message || '')) throw err;
    console.warn('Database connection was dropped, retrying once:', err.message);
    // If every connection went at once the database is coming back up, and an
    // immediate retry just lands on a server that is not listening yet.
    await new Promise(resolve => setTimeout(resolve, 2000));
    return pool.query(text, params);
  }
}

// Pull every drawing currently on this job's ArcSite project into job_attachments
router.post('/:id/arcsite-pull-drawings', requireRole('admin', 'office'), async (req, res) => {
  try {
    const pool = require('../db/pool');
    const { rows: [job] } = await pool.query('SELECT * FROM jobs WHERE id=$1', [req.params.id]);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    if (!job.arcsite_project_id && !(formatJobNumber(job) && await relinkArcsiteProject(pool, job))) {
      return res.status(400).json({ error: 'Send this job to ArcSite first' });
    }

    const drawings = await arcsite.listProjectDrawings(job.arcsite_project_id);
    const pulled = [];
    const skipped = [];

    for (const summary of drawings) {
      try {
        const drawing = await arcsite.getDrawing(summary.id);
        const label = drawing.name || summary.name || summary.id;
        // Prefer the image (PNG) so it can be viewed inline in the app and
        // merged straight into the quote PDF, same as product brochures.
        if (!drawing.png_url && !drawing.pdf_url) {
          skipped.push(`${label} (not ready yet — try again shortly)`);
          continue;
        }

        // Trust which endpoint we called, not the CDN's Content-Type header —
        // ArcSite's asset URLs don't reliably report it, which was causing
        // PNG drawings to be stored with the wrong mime type.
        let isPng = !!drawing.png_url;
        let { buffer } = await arcsite.downloadFile(isPng ? drawing.png_url : drawing.pdf_url);
        console.log(`ArcSite drawing "${label}": ${isPng ? 'PNG' : 'PDF'} ${asMb(buffer.length)}`);

        // Only worth trading resolution for size when the bytes have to fit in
        // a database column.
        if (!fileStore.isConfigured() && isPng && buffer.length > SOFT_DRAWING_BYTES && drawing.pdf_url) {
          const pdf = await arcsite.downloadFile(drawing.pdf_url);
          console.log(`ArcSite drawing "${label}": PNG too large, PDF is ${asMb(pdf.buffer.length)}`);
          // Only worth taking if it is actually smaller — a raster-heavy drawing
          // can export to a PDF that just wraps the same image.
          if (pdf.buffer.length < buffer.length) {
            buffer = pdf.buffer;
            isPng = false;
          }
        }

        const ceiling = fileStore.isConfigured() ? MAX_DRAWING_BYTES : MAX_DRAWING_DB_BYTES;
        if (buffer.length > ceiling) {
          skipped.push(`${label} (${asMb(buffer.length)} — too large to store)`);
          continue;
        }

        const contentType = isPng ? 'image/png' : 'application/pdf';
        const ext = isPng ? 'png' : 'pdf';
        const filename = `${drawing.name || 'Drawing'}.${ext}`;

        // And the same drawing as measurements rather than as a picture of
        // them. The PNG is what goes on a quote; the DXF is the only one of
        // the two the drawing tool can price, and ArcSite hands over its URL
        // in the same response the picture came from — so taking it now costs
        // one more download and saves somebody exporting the file by hand and
        // then hunting for it in a file picker.
        //
        // Not every drawing has one. It is null until the app has finished
        // uploading, and exporting DXF is a paid ArcSite feature, so an
        // account without it simply never sees the field. Nothing here
        // depends on it arriving.
        let dxf = null;
        if (drawing.dxf_url) {
          try {
            const got = await arcsite.downloadFile(drawing.dxf_url);
            if (got.buffer.length > MAX_DXF_BYTES) {
              console.warn(`ArcSite DXF for "${label}" is ${asMb(got.buffer.length)} — left behind`);
            } else {
              dxf = got.buffer;
            }
          } catch (err) {
            // The picture is what was asked for. A drawing that arrives
            // without its measurements is still the drawing, so this is noted
            // and the pull carries on rather than failing the lot.
            console.warn(`ArcSite DXF for "${label}" could not be fetched:`, err.message);
          }
        }

        // The bucket holds the bytes where it can; the row keeps the record.
        const storageKey = fileStore.isConfigured()
          ? await fileStore.putObject({ prefix: `jobs/${job.id}/drawings`, filename, buffer, contentType })
          : null;
        const dataUrl = storageKey ? null : `data:${contentType};base64,${buffer.toString('base64')}`;

        const dxfKey = dxf && fileStore.isConfigured()
          ? await fileStore.putObject({
            prefix: `jobs/${job.id}/drawings`,
            filename: `${drawing.name || 'Drawing'}.dxf`,
            buffer: dxf,
            contentType: DXF_CONTENT_TYPE,
          })
          : null;
        const dxfInline = dxf && !dxfKey
          ? `data:${DXF_CONTENT_TYPE};base64,${dxf.toString('base64')}`
          : null;

        // Re-pulling a drawing replaces the row, which would leave the file it
        // used to point at orphaned in the bucket. The old key has to be read
        // before the upsert overwrites it.
        const { rows: [existing] } = await pool.query(
          'SELECT storage_key, dxf_storage_key FROM job_attachments WHERE job_id=$1 AND arcsite_drawing_id=$2',
          [job.id, drawing.id]
        );

        await queryRetryingDroppedConnection(
          pool,
          `INSERT INTO job_attachments
             (job_id, uploaded_by, filename, mime_type, data_base64, arcsite_drawing_id, storage_key, size_bytes,
              dxf_storage_key, dxf_base64, dxf_bytes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (job_id, arcsite_drawing_id) WHERE arcsite_drawing_id IS NOT NULL DO UPDATE
             SET filename=EXCLUDED.filename, mime_type=EXCLUDED.mime_type,
                 data_base64=EXCLUDED.data_base64, storage_key=EXCLUDED.storage_key,
                 size_bytes=EXCLUDED.size_bytes, created_at=NOW(),
                 -- A re-pull that could not get the DXF keeps the one already
                 -- held. Dropping measurements because ArcSite happened to be
                 -- slow to upload them this time would be a strange way to
                 -- repay somebody for pressing the button twice.
                 dxf_storage_key=COALESCE(EXCLUDED.dxf_storage_key, job_attachments.dxf_storage_key),
                 dxf_base64=COALESCE(EXCLUDED.dxf_base64, job_attachments.dxf_base64),
                 dxf_bytes=COALESCE(EXCLUDED.dxf_bytes, job_attachments.dxf_bytes)`,
          [job.id, req.user.id, filename, contentType, dataUrl, drawing.id, storageKey, buffer.length,
            dxfKey, dxfInline, dxf ? dxf.length : null]
        );
        if (existing?.storage_key && existing.storage_key !== storageKey) {
          await fileStore.deleteObject(existing.storage_key);
        }
        if (existing?.dxf_storage_key && dxfKey && existing.dxf_storage_key !== dxfKey) {
          await fileStore.deleteObject(existing.dxf_storage_key);
        }
        pulled.push(filename);
      } catch (err) {
        console.error('ArcSite drawing pull failed for', summary.id, err);
        // "Connection terminated unexpectedly" means nothing to whoever clicked
        // the button, and it reads like the drawing is broken when it isn't.
        const reason = DROPPED_CONNECTION.test(err.message || '')
          ? 'lost the database connection — try again'
          : err.message;
        skipped.push(`${summary.name || summary.id} (${reason})`);
      }
    }

    res.json({ pulled, skipped, arcsite_project_id: job.arcsite_project_id });
  } catch (err) {
    console.error('ArcSite pull-drawings failed:', err);
    res.status(err.status || 502).json({ error: err.message || 'Failed to pull drawings from ArcSite' });
  }
});

// Attachments (photos from site)
const pool = require('../db/pool');
// ?category=pre_install|post_install narrows to one tab's photos. Omitted
// returns everything, which is what the quote attachment picker wants.
router.get('/:id/attachments', async (req, res) => {
  const { category } = req.query;
  const params = [req.params.id];
  let filter = '';
  if (category === 'pre_install' || category === 'post_install') {
    params.push(category);
    filter = ' AND a.category = $2';
  }
  try {
    const { rows } = await pool.query(
      // plan_json comes back with the list rather than behind another request:
      // it is a handful of corners, the Pre-Install tab needs to know which
      // rows are drawings in order to offer to open them, and the drawing tool
      // needs the corners themselves the moment one is picked.
      `SELECT a.id, a.filename, a.mime_type, a.created_at, a.arcsite_drawing_id, a.category,
              a.plan_json, u.name AS uploader_name,
              -- Whether the measurements came down with the picture, so the
              -- drawing tool can offer this drawing by name instead of
              -- sending somebody to a file picker. The text itself stays
              -- behind its own request: it is the one part of an attachment
              -- that nothing on the tab needs until somebody asks to price it.
              (a.dxf_storage_key IS NOT NULL OR a.dxf_base64 IS NOT NULL) AS has_dxf,
              -- Whether this one is on the customer's service report, so the
              -- tab can draw the tick already ticked.
              a.show_on_report
       FROM job_attachments a LEFT JOIN users u ON u.id = a.uploaded_by
       WHERE a.job_id=$1${filter} ORDER BY a.created_at DESC`,
      params
    );
    res.json(rows);
  } catch { res.status(500).json({ error: 'Server error' }); }
});
// The DXF that came down with a pulled ArcSite drawing, as text, for the
// drawing tool to read its outlines out of.
router.get('/:id/attachments/:attId/dxf', async (req, res) => {
  try {
    const { rows: [row] } = await pool.query(
      'SELECT dxf_storage_key, dxf_base64 FROM job_attachments WHERE id=$1 AND job_id=$2',
      [req.params.attId, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (!row.dxf_storage_key && !row.dxf_base64) {
      return res.status(404).json({ error: 'No measurements came with this drawing' });
    }
    const buf = await fileStore.readBytes({ key: row.dxf_storage_key, inline: row.dxf_base64 });
    // Sent as text, which is what it is and what the reader wants. Labelling
    // it as DXF here only persuades the browser to download it instead.
    res.set('Content-Type', 'text/plain; charset=utf-8');
    res.send(buf.toString('utf8'));
  } catch (err) {
    console.error('Attachment DXF read failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});
router.get('/:id/attachments/:attId/data', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM job_attachments WHERE id=$1 AND job_id=$2', [req.params.attId, req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    // Bytes live in the bucket for anything stored since that was set up, and
    // in the row itself for everything before it.
    const buf = await fileStore.readAttachmentBuffer(rows[0]);
    res.set('Content-Type', rows[0].mime_type || 'image/jpeg');
    res.set('Content-Disposition', `inline; filename="${rows[0].filename}"`);
    res.send(buf);
  } catch (err) {
    console.error('Attachment read failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});
// What a drawing is allowed to be, checked before it is stored rather than
// trusted. A plan is a handful of corners; anything claiming to be one with
// ten thousand of them is not a back yard, and the column is not a dumping
// ground for whatever a client felt like posting.
const MAX_PLAN_POINTS = 2000;
function cleanPlan(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : null);
  const points = (Array.isArray(input.points) ? input.points : [])
    .slice(0, MAX_PLAN_POINTS)
    .map(p => ({ x: num(p?.x), y: num(p?.y) }))
    .filter(p => p.x !== null && p.y !== null);
  if (!points.length) return null;
  const objects = (Array.isArray(input.objects) ? input.objects : [])
    .slice(0, MAX_PLAN_POINTS)
    .map(o => ({
      id: String(o?.id ?? '').slice(0, 40) || null,
      kind: String(o?.kind ?? '').slice(0, 40),
      run: num(o?.run) ?? 0,
      atM: num(o?.atM) ?? 0,
      widthM: num(o?.widthM) ?? 1,
    }))
    .filter(o => o.kind);
  return {
    points,
    closed: input.closed === true,
    objects,
    // Which calculator was last run over it, so opening it again picks up
    // where it was left rather than as a bare outline.
    calculator: typeof input.calculator === 'string' ? input.calculator.slice(0, 40) : null,
    options: input.options && typeof input.options === 'object' && !Array.isArray(input.options)
      ? input.options : null,
  };
}

router.post('/:id/attachments', async (req, res) => {
  const { filename, mime_type, data_base64, category } = req.body;
  if (!data_base64 || !filename) return res.status(400).json({ error: 'filename and data_base64 required' });
  const plan = cleanPlan(req.body.plan_json);
  try {
    // iPhone HEICs arrive uncompressed — no browser outside Safari can decode
    // them, so the client couldn't downscale them. Converted to JPEG here.
    const normalised = await normaliseImageDataUrl(data_base64);
    const storedDataUrl = normalised.dataUrl;
    const storedName = normaliseFilename(filename, normalised.converted);
    const contentType = normalised.mimeType || mime_type || 'image/jpeg';
    const buffer = Buffer.from(fileStore.stripDataUrl(storedDataUrl), 'base64');
    const storageKey = fileStore.isConfigured()
      ? await fileStore.putObject({ prefix: `jobs/${req.params.id}/photos`, filename: storedName, buffer, contentType })
      : null;

    const { rows } = await pool.query(
      `INSERT INTO job_attachments
         (job_id, uploaded_by, filename, mime_type, data_base64, category, storage_key, size_bytes, plan_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING id, filename, mime_type, created_at, category, plan_json`,
      [req.params.id, req.user.id, storedName, contentType, storageKey ? null : storedDataUrl,
       category === 'post_install' ? 'post_install' : 'pre_install', storageKey, buffer.length,
       plan ? JSON.stringify(plan) : null]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error('Attachment upload failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});
// Saving a drawing that already exists.
//
// A drawing gets opened again — the yard was measured on Tuesday and the deck
// moved on Thursday — and what comes back has to replace it rather than sit
// beside it. Without this, every visit to the drawing tool left another copy
// on the Pre-Install tab and nobody could tell which was current.
//
// Only ever a drawing: a photograph has no plan behind it and nothing here
// should be able to overwrite one.
router.put('/:id/attachments/:attId', async (req, res) => {
  const { filename, data_base64 } = req.body;
  const plan = cleanPlan(req.body.plan_json);
  if (!plan) return res.status(400).json({ error: 'A drawing needs a plan behind it.' });
  try {
    const { rows: [existing] } = await pool.query(
      'SELECT id, plan_json, storage_key FROM job_attachments WHERE id=$1 AND job_id=$2',
      [req.params.attId, req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Not found' });
    if (!existing.plan_json) {
      return res.status(400).json({ error: 'That attachment is not a drawing.' });
    }

    const name = normaliseFilename(String(filename || 'Drawing.svg'), false);
    let storageKey = existing.storage_key;
    let inline = null;
    let size = null;
    if (data_base64) {
      const buffer = Buffer.from(fileStore.stripDataUrl(data_base64), 'base64');
      size = buffer.length;
      if (fileStore.isConfigured()) {
        storageKey = await fileStore.putObject({
          prefix: `jobs/${req.params.id}/photos`, filename: name,
          buffer, contentType: 'image/svg+xml',
        });
        // The old object is replaced, not kept: it is the same drawing, and a
        // bucket full of every version anybody ever saved is not a feature.
        if (existing.storage_key && existing.storage_key !== storageKey) {
          await fileStore.deleteObject(existing.storage_key).catch(() => {});
        }
      } else {
        storageKey = null;
        inline = data_base64;
      }
    }

    const { rows } = await pool.query(
      `UPDATE job_attachments
          SET filename = $1,
              mime_type = 'image/svg+xml',
              plan_json = $2,
              data_base64 = COALESCE($3, data_base64),
              storage_key = $4,
              size_bytes = COALESCE($5, size_bytes)
        WHERE id = $6 AND job_id = $7
        RETURNING id, filename, mime_type, created_at, category, plan_json`,
      [name, JSON.stringify(plan), inline, storageKey, size, req.params.attId, req.params.id]);
    res.json(rows[0]);
  } catch (err) {
    console.error('Drawing save failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Whether this photo goes on the service report the customer is sent.
//
// Only a post-install image can be ticked: the Pre-Install tab is the office's
// own working material, and a PDF on the tab is a COC or a producer statement,
// sent as its own document rather than drawn on the report.
router.put('/:id/attachments/:attId/report', async (req, res) => {
  const show = req.body?.show_on_report === true;
  try {
    const { rows } = await pool.query(
      `UPDATE job_attachments SET show_on_report = $1
        WHERE id = $2 AND job_id = $3
          AND category = 'post_install'
          AND mime_type LIKE 'image/%'
        RETURNING id, show_on_report`,
      [show, req.params.attId, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Not a post-install photo on this job' });
    res.json(rows[0]);
  } catch (err) {
    console.error('Report photo toggle failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/:id/attachments/:attId', requireDeleter, async (req, res) => {
  try {
    // Delete the row first — the record disappearing is what the user asked
    // for, and a file left in the bucket is a tidy-up rather than a failure.
    const { rows } = await pool.query(
      'DELETE FROM job_attachments WHERE id=$1 AND job_id=$2 RETURNING storage_key',
      [req.params.attId, req.params.id]
    );
    if (rows[0]?.storage_key) await fileStore.deleteObject(rows[0].storage_key);
    res.json({ message: 'Deleted' });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

// ── Job Costs ─────────────────────────────────────────────────────────────────

router.get('/:id/costs', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT c.*, s.gst_treatment, s.created_at AS scan_date
       FROM job_costs c
       LEFT JOIN job_cost_scans s ON s.id = c.scan_id
       WHERE c.job_id=$1 ORDER BY c.created_at, c.sort_order`,
      [req.params.id]
    );
    // What was bought for this job, and for whoever may see it, what it cost.
    // The crew get the list and the quantities: thirteen downlights are
    // thirteen downlights whatever we paid for them.
    res.json(hideCostsFrom(req.user, rows, ['unit_price']));
  } catch (err) { res.status(500).json({ error: err.message }); }
});


// Admin only, like the edit above it. Both change the numbers a job's margin
// is worked out from, and deleting a cost line is the more final of the two:
// there is nothing on the screen that puts it back, and nothing anywhere that
// says it was ever there. Anybody signed in could do it, which was a wider
// hole than the one that stopped them reading the figure in the first place.
router.delete('/:id/costs/:costId', requireDeleter, async (req, res) => {
  try {
    await pool.query('DELETE FROM job_costs WHERE id=$1 AND job_id=$2', [req.params.costId, req.params.id]);
    res.json({ message: 'Deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id/cost-scans', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT s.id, s.job_id, s.mime_type, s.gst_treatment, s.created_at,
              s.supplier, s.invoice_number, s.invoice_date, s.document_type, s.supplier_gst_number,
              (s.document_base64 IS NOT NULL OR s.storage_key IS NOT NULL) AS has_document,
              COALESCE((SELECT SUM(ROUND(c.quantity * c.unit_price))
                          FROM job_costs c WHERE c.scan_id = s.id), 0)::int AS total_cents,
              (SELECT COUNT(*)::int FROM job_costs c WHERE c.scan_id = s.id) AS item_count
         FROM job_cost_scans s
        WHERE s.job_id = $1
        ORDER BY COALESCE(s.invoice_date, s.created_at::date) DESC, s.created_at DESC`,
      [req.params.id]
    );
    // Which supplier, which invoice, how many lines — and what it came to only
    // for somebody who may see that.
    res.json(hideCostsFrom(req.user, rows, ['total_cents']));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Correcting a line the scanner read wrong — a mistyped description, a quantity
// off by one, or a credit that came through positive. Admin only: these are the
// numbers the job's margin is worked out from.
router.put('/:id/costs/:costId', requireRole('admin'), async (req, res) => {
  const { description, quantity, unit_price } = req.body || {};
  if (description !== undefined && !String(description).trim()) {
    return res.status(400).json({ error: 'Give the line a description' });
  }
  const qty = quantity === undefined ? null : Number(quantity);
  if (qty !== null && (!Number.isFinite(qty) || qty <= 0)) {
    return res.status(400).json({ error: 'Quantity must be more than zero' });
  }
  // unit_price is deliberately allowed to be negative — that is what a credit
  // is, and being able to put one right is half the point of this endpoint.
  const price = unit_price === undefined ? null : Number(unit_price);
  if (price !== null && !Number.isFinite(price)) {
    return res.status(400).json({ error: 'Unit price must be a number' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE job_costs
          SET description = COALESCE($1, description),
              quantity    = COALESCE($2, quantity),
              unit_price  = COALESCE($3, unit_price)
        WHERE id = $4 AND job_id = $5
        RETURNING *`,
      [description === undefined ? null : String(description).trim(),
       qty, price === null ? null : Math.round(price * 100),
       req.params.costId, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Cost line not found on this job' });
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// A line the scanner missed altogether. Added against the document it belongs
// to, so it reads as part of that invoice rather than as a stray cost.
router.post('/:id/cost-scans/:scanId/costs', requireRole('admin'), async (req, res) => {
  const { description, quantity, unit_price } = req.body || {};
  if (!String(description || '').trim()) return res.status(400).json({ error: 'Give the line a description' });
  const qty = Number(quantity === undefined ? 1 : quantity);
  if (!Number.isFinite(qty) || qty <= 0) return res.status(400).json({ error: 'Quantity must be more than zero' });
  const price = Number(unit_price === undefined ? 0 : unit_price);
  if (!Number.isFinite(price)) return res.status(400).json({ error: 'Unit price must be a number' });
  try {
    const { rows: [scan] } = await pool.query(
      'SELECT id, supplier, document_type, cost_kind FROM job_cost_scans WHERE id=$1 AND job_id=$2',
      [req.params.scanId, req.params.id]
    );
    if (!scan) return res.status(404).json({ error: 'Document not found on this job' });
    const { rows: [next] } = await pool.query(
      'SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM job_costs WHERE scan_id=$1', [req.params.scanId]
    );
    const { rows: [row] } = await pool.query(
      `INSERT INTO job_costs (job_id, scan_id, description, sku, quantity, unit_price, sort_order, cost_kind)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.params.id, req.params.scanId, String(description).trim(), req.body.sku || null, qty, Math.round(price * 100), next.n, scan.cost_kind]
    );
    // A line the scan missed and somebody typed in is still something we
    // bought, so it reaches the price list by the same route as the rest.
    await priceListIntake.intake({
      lines: [{ description: String(description).trim(), sku: req.body.sku, cost_cents: Math.round(price * 100) }],
      supplier: scan.supplier,
      documentType: scan.document_type,
      costKind: scan.cost_kind,
    });
    res.status(201).json(row);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// The supplier name and date are what the costs are grouped and sorted by, so a
// misread one has to be correctable too — otherwise a whole invoice sits under
// "Supplier not read" with no way out.
router.patch('/:id/cost-scans/:scanId', requireRole('admin'), async (req, res) => {
  const { supplier, invoice_number, invoice_date, document_type } = req.body || {};
  if (invoice_date !== undefined && invoice_date !== null && invoice_date !== ''
      && !/^\d{4}-\d{2}-\d{2}$/.test(String(invoice_date))) {
    return res.status(400).json({ error: 'Date must be YYYY-MM-DD' });
  }
  if (document_type !== undefined && !['invoice', 'credit_note'].includes(document_type)) {
    return res.status(400).json({ error: 'Document type must be invoice or credit_note' });
  }
  try {
    // Read before writing, so the name the scan originally produced can be
    // remembered as another way of spelling the one being typed now.
    const { rows: [before] } = await pool.query(
      'SELECT supplier, supplier_gst_number FROM job_cost_scans WHERE id=$1 AND job_id=$2',
      [req.params.scanId, req.params.id]
    );
    const { rows } = await pool.query(
      `UPDATE job_cost_scans
          SET supplier       = COALESCE($1, supplier),
              invoice_number = COALESCE($2, invoice_number),
              invoice_date   = COALESCE($3, invoice_date),
              document_type  = COALESCE($4, document_type)
        WHERE id = $5 AND job_id = $6
        RETURNING id, supplier, invoice_number, invoice_date, document_type, supplier_gst_number`,
      [supplier === undefined ? null : String(supplier).trim().slice(0, 255) || null,
       invoice_number === undefined ? null : String(invoice_number).trim().slice(0, 100) || null,
       invoice_date === undefined || invoice_date === '' ? null : invoice_date,
       document_type === undefined ? null : document_type,
       req.params.scanId, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Document not found on this job' });

    // A name typed in by hand is the one moment we know we are right about who
    // sent a document, so it is kept — against the GST number printed on it,
    // and against whatever the scan had read.
    if (supplier) {
      await supplierMemory.learn({
        supplier: rows[0].supplier,
        gstNumber: rows[0].supplier_gst_number,
        readAs: before?.supplier,
      });
    }

    // Marking a document a credit note makes its lines come OFF the job, and
    // marking one back an invoice puts them back on. Without this the card
    // would read CREDIT NOTE over a column of positive costs — and every
    // document scanned before the credit-note fix needs exactly this one
    // click to be put right.
    let resigned = 0;
    if (document_type) {
      const { rowCount } = await pool.query(
        `UPDATE job_costs
            SET unit_price = $1 * ABS(unit_price)
          WHERE scan_id = $2 AND job_id = $3
            AND unit_price <> $1 * ABS(unit_price)`,
        [document_type === 'credit_note' ? -1 : 1, req.params.scanId, req.params.id]
      );
      resigned = rowCount;
    }
    res.json({ ...rows[0], resigned_lines: resigned });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Removing a whole scanned document and everything it brought in with it.
router.delete('/:id/cost-scans/:scanId', requireDeleter, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT storage_key FROM job_cost_scans WHERE id=$1 AND job_id=$2',
      [req.params.scanId, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    // The cost lines go first — job_costs.scan_id is ON DELETE SET NULL, so
    // deleting the scan alone would leave them behind with nothing to group
    // them under.
    await pool.query('DELETE FROM job_costs WHERE scan_id=$1 AND job_id=$2', [req.params.scanId, req.params.id]);
    await pool.query('DELETE FROM job_cost_scans WHERE id=$1 AND job_id=$2', [req.params.scanId, req.params.id]);
    if (rows[0].storage_key) await fileStore.deleteObject(rows[0].storage_key).catch(() => {});
    res.json({ message: 'Deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// The supplier's own document. Every price on the job is printed on it, so it
// goes with the costs rather than with the job: there is no point taking a
// column off a page and leaving the invoice it was read from one click away.
router.get('/:id/cost-scans/:scanId/document', requireCosts, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT document_base64, storage_key, mime_type FROM job_cost_scans WHERE id=$1 AND job_id=$2',
      [req.params.scanId, req.params.id]
    );
    if (!rows[0] || (!rows[0].document_base64 && !rows[0].storage_key)) {
      return res.status(404).json({ error: 'Not found' });
    }
    const buf = await fileStore.readBytes({ key: rows[0].storage_key, inline: rows[0].document_base64 });
    res.set('Content-Type', rows[0].mime_type || 'image/jpeg');
    res.send(buf);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
