const express = require('express');
const router = express.Router();
const pool = require('../db/pool');
const { authenticate, requireRole, requireDeleter } = require('../middleware/auth');
const { extractLineItems } = require('../services/invoiceExtract');
const fileStore = require('../services/fileStore');
const xeroBills = require('../services/xeroBills');
const supplierMemory = require('../services/supplierMemory');
const linePlacement = require('../services/linePlacement');
const { looksLikeAProduct } = require('../services/priceListIntake');

router.use(authenticate);
// Admin only, the whole section. This is Operating Costs: the power bill, the
// accountant, the insurance — what it costs to keep the doors open rather than
// what any one job cost. Several routes below were already admin; the reads
// were not, and the reads are the part that tells you what the business spends.
//
// /suppliers goes behind it too. The only screen outside this section that
// asks for it is a job's Costs tab, where the form it feeds is admin-only
// anyway, so nobody loses a field they could have used.
router.use(requireRole('admin'));

// The supplier names already in use, for a form to offer rather than have one
// retyped a third way. Shared by the Costs tab and the Invoice Inbox.
router.get('/suppliers', async (req, res) => {
  try {
    res.json(await supplierMemory.knownSuppliers(200));
  } catch { res.json([]); }
});

// Line items are stored two different ways depending on how the scan arrived:
// a job-linked scan has real job_costs rows, an unlinked one only has whatever
// Claude parsed off the PDF. Both are summed to a single total so the two
// folders read the same way.
const TOTAL_FROM_JOB_COSTS = `
  COALESCE((
    SELECT SUM(c.quantity * c.unit_price) FROM job_costs c WHERE c.scan_id = s.id
  ), 0)`;

// ── Folders ──────────────────────────────────────────────────────────────────

// Flat list with parent_id — the client nests it. Counts are per folder rather
// than rolled up through the subtree, so a number next to a folder always means
// "filed directly in here".
router.get('/folders', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT f.*,
              (SELECT COUNT(*)::int FROM job_cost_scans s WHERE s.folder_id = f.id) AS document_count,
              (SELECT COUNT(*)::int FROM cost_folders c WHERE c.parent_id = f.id) AS child_count
       FROM cost_folders f
       ORDER BY f.name`
    );
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/folders', requireRole('admin'), async (req, res) => {
  const { name, parent_id } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: 'Folder name is required' });
  try {
    if (parent_id) {
      const { rows: [parent] } = await pool.query('SELECT id FROM cost_folders WHERE id = $1', [parent_id]);
      if (!parent) return res.status(404).json({ error: 'That parent folder no longer exists' });
    }
    const { rows } = await pool.query(
      'INSERT INTO cost_folders (name, parent_id, created_by) VALUES ($1,$2,$3) RETURNING *',
      [name.trim(), parent_id || null, req.user.id]
    );
    res.status(201).json({ ...rows[0], document_count: 0, child_count: 0 });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({
        error: parent_id
          ? 'That folder already has a subfolder with this name'
          : 'A folder with that name already exists',
      });
    }
    res.status(500).json({ error: err.message });
  }
});

router.put('/folders/:id', requireRole('admin'), async (req, res) => {
  const { name } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: 'Folder name is required' });
  try {
    const { rowCount } = await pool.query(
      'UPDATE cost_folders SET name = $1 WHERE id = $2', [name.trim(), req.params.id]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Folder not found' });
    res.json({ message: 'Renamed' });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A folder with that name already exists' });
    res.status(500).json({ error: err.message });
  }
});

// Refuses while the folder still holds anything — documents or subfolders —
// rather than quietly cutting a subtree loose where nobody would find it again.
router.delete('/folders/:id', requireDeleter, async (req, res) => {
  try {
    const { rows: [count] } = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM job_cost_scans WHERE folder_id = $1) AS docs,
              (SELECT COUNT(*)::int FROM cost_folders WHERE parent_id = $1) AS kids`,
      [req.params.id]
    );
    if (count.docs > 0 || count.kids > 0) {
      const parts = [];
      if (count.docs) parts.push(`${count.docs} document${count.docs === 1 ? '' : 's'}`);
      if (count.kids) parts.push(`${count.kids} subfolder${count.kids === 1 ? '' : 's'}`);
      return res.status(409).json({
        error: `This folder still holds ${parts.join(' and ')}. Empty it first.`,
      });
    }
    const { rowCount } = await pool.query('DELETE FROM cost_folders WHERE id = $1', [req.params.id]);
    if (rowCount === 0) return res.status(404).json({ error: 'Folder not found' });
    res.json({ message: 'Deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Direct costs — supplier invoices attached to a job ───────────────────────

router.get('/direct', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT s.id, s.supplier, s.invoice_number, s.mime_type, s.created_at, s.job_id,
              s.document_type, s.xero_bill_id, s.xero_bill_status, s.xero_bill_linked, s.xero_bill_sent_at,
              s.xero_bill_approved_at, (SELECT name FROM users u WHERE u.id = s.xero_bill_approved_by) AS xero_bill_approved_by_name,
              -- Whether its lines add up to the document's total, and what
              -- happened sending it by itself (services/billAutoSend.js).
              s.total_check, s.total_check_note, s.auto_sent_at, s.auto_send_error,
              s.document_total, s.total_incl_gst,
              j.job_number, j.external_ref, j.description AS job_description,
              c.name AS customer_name,
              s.parsed_items,
              ${TOTAL_FROM_JOB_COSTS} AS total_cents,
              (SELECT COUNT(*)::int FROM job_costs jc WHERE jc.scan_id = s.id) AS item_count
       FROM job_cost_scans s
       JOIN jobs j ON j.id = s.job_id
       LEFT JOIN customers c ON c.id = j.customer_id
       WHERE s.job_id IS NOT NULL AND (s.document_base64 IS NOT NULL OR s.storage_key IS NOT NULL)
       ORDER BY s.created_at DESC`
    );
    // Lines read off the PDF against costs the job actually carries. A gap is
    // a line that was read and then went nowhere — which is the whole thing
    // this is here to catch.
    res.json((await linePlacement.tally(rows, looksLikeAProduct))
      .map(({ parsed_items, ...row }) => row));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Operating costs — filed by supplier folder ───────────────────────────────

router.get('/operating', async (req, res) => {
  const { folder_id } = req.query;
  try {
    const { rows } = await pool.query(
      `SELECT s.id, s.supplier, s.invoice_number, s.mime_type, s.created_at,
              s.folder_id, s.parsed_items, f.name AS folder_name,
              s.document_type, s.xero_bill_id, s.xero_bill_status, s.xero_bill_linked, s.xero_bill_sent_at,
              s.xero_bill_approved_at, (SELECT name FROM users u WHERE u.id = s.xero_bill_approved_by) AS xero_bill_approved_by_name
       FROM job_cost_scans s
       LEFT JOIN cost_folders f ON f.id = s.folder_id
       WHERE s.status = 'filed'
         AND ($1::uuid IS NULL OR s.folder_id = $1::uuid)
       ORDER BY s.created_at DESC`,
      [folder_id || null]
    );
    res.json(await linePlacement.tally(rows, looksLikeAProduct));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Everything still unaccounted for, across both tabs.
//
// Filing a document puts the PDF somewhere. It does not say where the things
// on the PDF went, and for a long time nothing did — a receipt for a drill
// and a box of screws could sit in Operating Costs / Tools / Kyle with the
// drill in the warehouse and the screws nowhere at all, and the only way to
// notice was to open the PDF and remember.
//
// So the question is asked of everything already filed, not just of what is
// arriving: which lines, on which documents, have nowhere to go yet.
router.get('/unaccounted', async (req, res) => {
  try {
    const { rows: operating } = await pool.query(
      `SELECT s.id, s.supplier, s.invoice_number, s.created_at, s.parsed_items,
              s.folder_id, s.placement_required, f.name AS folder_name
         FROM job_cost_scans s
         LEFT JOIN cost_folders f ON f.id = s.folder_id
        WHERE s.status = 'filed' AND s.job_id IS NULL
          AND s.cost_kind IS DISTINCT FROM 'subcontractor'
        ORDER BY s.created_at DESC`
    );
    const { rows: direct } = await pool.query(
      `SELECT s.id, s.supplier, s.invoice_number, s.created_at, s.parsed_items,
              s.job_id, j.job_number, j.external_ref,
              (SELECT COUNT(*)::int FROM job_costs jc WHERE jc.scan_id = s.id) AS item_count
         FROM job_cost_scans s
         JOIN jobs j ON j.id = s.job_id
        WHERE s.document_base64 IS NOT NULL OR s.storage_key IS NOT NULL
        ORDER BY s.created_at DESC`
    );

    const shortOf = rows => rows.filter(r => r.lines_missing > 0);
    const ops = shortOf(await linePlacement.tally(operating, looksLikeAProduct));
    const dir = shortOf(await linePlacement.tally(direct, looksLikeAProduct));
    const sum = rows => rows.reduce((n, r) => n + r.lines_missing, 0);

    // The folder path, so a document in Tools / Kyle is findable from the list
    // rather than naming a folder that appears three times in the tree.
    const tree = await folderPaths();
    const strip = ({ parsed_items, ...row }) => row;

    res.json({
      operating: { documents: ops.length, lines: sum(ops) },
      direct: { documents: dir.length, lines: sum(dir) },
      documents: [
        ...ops.map(r => ({ ...strip(r), where: tree.get(r.folder_id) || 'Operating Costs' })),
        ...dir.map(r => ({ ...strip(r), where: 'On a job' })),
      ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 200),
    });
  } catch (err) {
    console.error('[costs] unaccounted failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Each folder's full path, for naming where a document sits. The tree is small
// enough that reading it whole beats recursing in SQL.
async function folderPaths() {
  const { rows } = await pool.query('SELECT id, name, parent_id FROM cost_folders');
  const byId = new Map(rows.map(f => [f.id, f]));
  const out = new Map();
  for (const f of rows) {
    const parts = [];
    const seen = new Set();
    let cur = f;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      parts.unshift(cur.name);
      cur = cur.parent_id ? byId.get(cur.parent_id) : null;
    }
    out.set(f.id, parts.join(' / '));
  }
  return out;
}

// Upload a PDF or a photo of a receipt straight into a folder. The scanner
// reads the line items off it so a hand-filed document carries the same detail
// as one that arrived through the mailbox. A scan that finds nothing still
// files — the document is the point, the items are a bonus.
router.post('/documents', requireRole('admin', 'office'), async (req, res) => {
  const { folder_id, mime_type, data_base64 } = req.body;
  if (!folder_id) return res.status(400).json({ error: 'Choose a folder to file this in' });
  if (!data_base64 || !mime_type) return res.status(400).json({ error: 'File data required' });

  try {
    const { rows: [folder] } = await pool.query('SELECT id FROM cost_folders WHERE id = $1', [folder_id]);
    if (!folder) return res.status(404).json({ error: 'That folder no longer exists' });

    let scan = { items: [], gst_treatment: 'exclusive', supplier: null, invoice_number: null };
    let scan_error = null;
    try {
      scan = await extractLineItems({
        base64: data_base64, mimeType: mime_type,
        knownSuppliers: await supplierMemory.knownSuppliers(),
      });
      // A supplier whose name is only in their logo is recognised by the GST
      // number instead, from what earlier documents taught us.
      scan.supplier = (await supplierMemory.resolve({
        supplier: scan.supplier, gstNumber: scan.supplier_gst_number,
      })) || scan.supplier;
    } catch (err) {
      scan_error = err.message || 'Could not read the line items off this document';
    }
    // Typed in by hand beats anything read off the page, and is worth keeping.
    if (req.body.supplier?.trim()) {
      await supplierMemory.learn({
        supplier: req.body.supplier, gstNumber: scan.supplier_gst_number, readAs: scan.supplier,
      });
    }

    // Bytes to the bucket where there is one; the column stays the fallback.
    const stored = await fileStore.storeDataUrl({
      prefix: `cost-scans/${folder_id}`, filename: `receipt.${mime_type.split('/')[1] || 'bin'}`, dataUrl: data_base64,
    });

    const { rows } = await pool.query(
      `INSERT INTO job_cost_scans
         (folder_id, status, document_base64, mime_type, supplier, invoice_number,
          gst_treatment, parsed_items, storage_key, size_bytes, invoice_date, document_type,
          supplier_gst_number, due_date, document_total, total_incl_gst)
       VALUES ($1, 'filed', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING id, supplier, invoice_number, mime_type, created_at, folder_id, parsed_items`,
      [
        folder_id, stored ? null : data_base64, mime_type,
        req.body.supplier?.trim() || scan.supplier,
        req.body.invoice_number?.trim() || scan.invoice_number,
        scan.gst_treatment, JSON.stringify(scan.items),
        stored?.key || null, stored?.size || null,
        scan.invoice_date || null,
        scan.document_type === 'credit_note' ? 'credit_note' : 'invoice',
        scan.supplier_gst_number || null,
        scan.due_date || null,
        scan.document_total ?? null, scan.total_incl_gst ?? null,
      ]
    );
    res.status(201).json({ ...rows[0], scan_error });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Approves a scanned supplier bill or credit note, which sends it to Xero
// (services/xeroBills.js). Nothing reaches Xero without this.
router.post('/documents/:id/xero', async (req, res) => {
  try {
    res.json(await xeroBills.send(req.params.id, req.user?.id || null));
  } catch (err) {
    if (err instanceof xeroBills.BillError) return res.status(err.status).json({ error: err.message });
    console.error('[xero bills] send failed:', err?.response?.body || err.message);
    res.status(502).json({ error: xeroMessage(err) || 'Failed to send the bill to Xero' });
  }
});

// Xero's validation messages, from the SDK's thrown response.
function xeroMessage(err) {
  const body = err?.response?.body || err?.body;
  const messages = [];
  for (const el of body?.Elements || body?.elements || []) {
    for (const v of el.ValidationErrors || el.validationErrors || []) messages.push(v.Message || v.message);
  }
  if (messages.length) return `Xero said: ${messages.filter(Boolean).join('; ')}`;
  return body?.Detail || body?.detail ? `Xero said: ${body.Detail || body.detail}` : null;
}

// Serves the stored PDF. Job-linked scans already have a route under /jobs, but
// a filed operating cost has no job to hang off, so it needs its own.
router.get('/documents/:id', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT document_base64, storage_key, mime_type FROM job_cost_scans WHERE id = $1', [req.params.id]
    );
    if (!rows[0] || (!rows[0].document_base64 && !rows[0].storage_key)) {
      return res.status(404).json({ error: 'Not found' });
    }
    const buf = await fileStore.readBytes({ key: rows[0].storage_key, inline: rows[0].document_base64 });
    res.set('Content-Type', rows[0].mime_type || 'application/pdf');
    res.send(buf);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Move a filed document to a different folder, or delete it outright.
router.put('/documents/:id/folder', requireRole('admin', 'office'), async (req, res) => {
  const { folder_id } = req.body;
  if (!folder_id) return res.status(400).json({ error: 'folder_id required' });
  try {
    const { rowCount } = await pool.query(
      `UPDATE job_cost_scans SET folder_id = $1 WHERE id = $2 AND status = 'filed'`,
      [folder_id, req.params.id]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Document not found' });
    res.json({ message: 'Moved' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/documents/:id', requireDeleter, async (req, res) => {
  try {
    const { rows, rowCount } = await pool.query(
      `DELETE FROM job_cost_scans WHERE id = $1 AND status = 'filed' RETURNING storage_key`, [req.params.id]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Document not found' });
    if (rows[0].storage_key) await fileStore.deleteObject(rows[0].storage_key);
    res.json({ message: 'Deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
