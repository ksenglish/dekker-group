const express = require('express');
const router = express.Router();
const pool = require('../db/pool');
const { authenticate, authenticateAutomation, requireRole, requireDeleter } = require('../middleware/auth');
const fileStore = require('../services/fileStore');
const costFiling = require('../services/costFiling');
const priceListIntake = require('../services/priceListIntake');
const subcontractors = require('../services/subcontractors');
const supplierMemory = require('../services/supplierMemory');
const { extractLineItems } = require('../services/invoiceExtract');
const { matchProduct, groupSame, usableSku } = require('../services/productMatch');
const { DEFAULT_MARKUP, sellFrom } = require('../services/costsToPriceList');
const { looksLikeAProduct } = require('../services/priceListIntake');
const linePlacement = require('../services/linePlacement');
const spend = require('../services/spend');

// Admin only, the whole inbox. What is sitting in PDF Check is every supplier
// invoice that has arrived and not yet been filed — what we are being charged,
// before anybody has decided which job wears it. The individual routes below
// keep their own `authenticate` / `authenticateAutomation`, which is harmless
// repetition; this is the gate.
//
// authenticateAutomation rather than authenticate, because the Gmail processor
// posts into this router with the API key and has no bearer token. It arrives
// here as the Automation user, whose role is admin, so it passes the check
// below on its own merits rather than by an exception carved around it.

// A real YYYY-MM-DD date, or null: a half-read date is worse than none.
const isoDate = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(`${v}T00:00:00Z`)) ? String(v) : null);

router.use(authenticateAutomation, requireRole('admin'));

// Count unmatched (for sidebar badge)
router.get('/count', authenticate, async (req, res) => {
  try {
    const { rows: [row] } = await pool.query(
      `SELECT COUNT(*)::int AS count FROM job_cost_scans WHERE status = 'unmatched'`
    );
    res.json({ count: row.count });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// List all unmatched scans
router.get('/', authenticate, async (req, res) => {
  try {
    // Deliberately not the document itself. This list sent every unmatched
    // PDF down with it, so opening PDF Check with a few dozen waiting meant
    // downloading all of them to show a list of suppliers and totals. The
    // client asks for one when someone actually clicks View PDF.
    const { rows } = await pool.query(
      `SELECT s.id, s.supplier, s.invoice_number, s.detected_job_number, s.parsed_items,
              s.mime_type, s.created_at, s.document_type,
              (s.document_base64 IS NOT NULL OR s.storage_key IS NOT NULL) AS has_document,
              -- Where the app thinks it goes, for a row that can be filed with
              -- one press instead of a hunt through the folder tree.
              s.suggested_folder_id, f.name AS suggested_folder_name, s.filed_because
       FROM job_cost_scans s
       LEFT JOIN cost_folders f ON f.id = s.suggested_folder_id
       WHERE s.status = 'unmatched'
       ORDER BY s.created_at DESC`
    );
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── What the scanner has already dealt with ──────────────────────────────────
//
// The scanner asks before it reads an invoice, and tells us again once it
// knows what the invoice is. Asking first is the point: reading a PDF costs an
// OCR pass and a model call, and the commonest duplicate — the same attachment
// riding along on every reply in a thread — can be recognised from the file's
// bytes alone, before a cent is spent on it.
//
// Claiming is the insert itself, so two runs that overlap cannot both decide
// they are the one handling an invoice.

// Folded the way the indexes fold it: same supplier, same number, however it
// was punctuated or capitalised.
const foldInvoice = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

router.post('/claim', authenticateAutomation, async (req, res) => {
  const fingerprint = String(req.body?.fingerprint || '').trim();
  if (!fingerprint) return res.status(400).json({ error: 'A fingerprint is needed to claim a document' });

  const supplier = String(req.body?.supplier || '').trim() || null;
  const invoiceNumber = String(req.body?.invoice_number || '').trim() || null;

  try {
    // Already claimed, by an earlier run or an earlier message in the thread.
    const { rows: [sameFile] } = await pool.query(
      'SELECT id, supplier, invoice_number, outcome, job_id, created_at FROM scanned_documents WHERE fingerprint = $1',
      [fingerprint]
    );

    // The same invoice as a different file: a supplier re-sending it, or a
    // statement attaching a fresh render of the same thing.
    let sameInvoice = null;
    if (supplier && invoiceNumber) {
      const { rows } = await pool.query(
        `SELECT id, supplier, invoice_number, outcome, job_id, created_at, 'scanner' AS found_in
           FROM scanned_documents
          WHERE fingerprint <> $1
            AND LOWER(TRIM(supplier)) = LOWER(TRIM($2))
            AND UPPER(REGEXP_REPLACE(COALESCE(invoice_number,''), '[^A-Za-z0-9]', '', 'g')) = $3
          UNION ALL
         SELECT id, supplier, invoice_number, status AS outcome, job_id, created_at, 'app' AS found_in
           FROM job_cost_scans
          WHERE LOWER(TRIM(supplier)) = LOWER(TRIM($2))
            AND UPPER(REGEXP_REPLACE(COALESCE(invoice_number,''), '[^A-Za-z0-9]', '', 'g')) = $3
          LIMIT 1`,
        [fingerprint, supplier, foldInvoice(invoiceNumber)]
      );
      sameInvoice = rows[0] || null;
    }

    if (sameFile) {
      // Our own earlier claim coming back with what it has since learned.
      await pool.query(
        `UPDATE scanned_documents
            SET supplier = COALESCE($2, supplier),
                invoice_number = COALESCE($3, invoice_number),
                outcome = COALESCE($4, outcome),
                job_id = COALESCE($5, job_id),
                updated_at = NOW()
          WHERE fingerprint = $1`,
        [fingerprint, supplier, invoiceNumber,
         String(req.body?.outcome || '').trim() || null, req.body?.job_id || null]
      );
      // A claim with nothing learned yet is a duplicate; one carrying what it
      // just read is the same run reporting back, and is not.
      const reporting = Boolean(supplier || invoiceNumber || req.body?.outcome);
      return res.json({
        claimed: reporting,
        reason: reporting ? 'updated' : 'same_file',
        duplicate_of: reporting ? null : sameFile,
      });
    }

    if (sameInvoice) {
      // Recorded so the next copy is recognised from its bytes alone.
      await pool.query(
        `INSERT INTO scanned_documents (fingerprint, supplier, invoice_number, outcome, source)
         VALUES ($1,$2,$3,'duplicate',$4) ON CONFLICT (fingerprint) DO NOTHING`,
        [fingerprint, supplier, invoiceNumber, String(req.body?.source || '').slice(0, 300) || null]
      );
      return res.json({ claimed: false, reason: 'same_invoice', duplicate_of: sameInvoice });
    }

    const { rows: [claimed] } = await pool.query(
      `INSERT INTO scanned_documents (fingerprint, supplier, invoice_number, outcome, job_id, source)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (fingerprint) DO NOTHING
       RETURNING id`,
      [fingerprint, supplier, invoiceNumber,
       String(req.body?.outcome || '').trim() || null, req.body?.job_id || null,
       String(req.body?.source || '').slice(0, 300) || null]
    );
    // Nothing returned means another run inserted it between the two queries.
    if (!claimed) return res.json({ claimed: false, reason: 'same_file' });
    res.json({ claimed: true, reason: 'new', id: claimed.id });
  } catch (err) {
    console.error('[invoice-inbox] claim failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Giving a claim back, when reading the invoice failed for a reason that might
// not happen next time. Without this a PDF that broke once would never be
// looked at again.
router.post('/release', authenticateAutomation, async (req, res) => {
  const fingerprint = String(req.body?.fingerprint || '').trim();
  if (!fingerprint) return res.status(400).json({ error: 'Which document?' });
  try {
    // Only a claim that got nowhere is given back. One that reached a job or
    // the inbox stays claimed, whatever the scanner thinks happened after.
    const { rowCount } = await pool.query(
      `DELETE FROM scanned_documents
        WHERE fingerprint = $1 AND job_id IS NULL
          AND (outcome IS NULL OR outcome IN ('failed', 'claimed'))`,
      [fingerprint]
    );
    res.json({ released: rowCount > 0 });
  } catch (err) {
    console.error('[invoice-inbox] release failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Automation: save an unmatched invoice to the inbox
router.post('/', authenticateAutomation, async (req, res) => {
  const { document_base64, mime_type, invoice_number, detected_job_number, parsed_items } = req.body;
  // The GST number printed on the document, which this endpoint used not to
  // have a column for at all — so every invoice that arrived by email was
  // stored with no way of ever saying who sent it. Entering the supplier's
  // number in Settings could not name them, because there was nothing on the
  // row to match it against.
  const gstNumber = String(req.body?.supplier_gst_number || '').trim() || null;
  // And the name is put through what the app already knows, the way every
  // other way in does: a GST number entered in Settings, or a spelling learnt
  // from a correction, beats whatever this document happened to be read as.
  const readAs = String(req.body?.supplier || '').trim() || null;
  const known = await supplierMemory
    .resolve({ supplier: readAs, gstNumber })
    .catch(() => null);
  const supplier = known || readAs;
  // What kind of document it is, as the scanner read it. A statement and an
  // invoice from the same supplier live in different folders, so the supplier
  // name alone cannot file either of them.
  const documentType = ['invoice', 'statement', 'credit_note', 'remittance', 'other']
    .includes(String(req.body?.document_type || '').toLowerCase())
    ? String(req.body.document_type).toLowerCase()
    : null;
  try {
    // Arrives from the Apps Script as a data URL; the bucket takes it from here.
    const stored = await fileStore.storeDataUrl({
      prefix: 'cost-scans/inbox',
      filename: `${invoice_number || 'invoice'}.pdf`,
      dataUrl: document_base64,
    });

    const { rows: [row] } = await pool.query(
      `INSERT INTO job_cost_scans
         (document_base64, mime_type, supplier, invoice_number, detected_job_number, parsed_items, status,
          storage_key, size_bytes, document_type, cost_kind, supplier_gst_number, invoice_date, due_date,
          document_total, total_incl_gst)
       VALUES ($1, $2, $3, $4, $5, $6, 'unmatched', $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING id, supplier, invoice_number, detected_job_number, created_at`,
      [
        stored ? null : document_base64,
        mime_type || 'application/pdf',
        supplier || null,
        invoice_number || null,
        detected_job_number || null,
        JSON.stringify(parsed_items || []),
        stored?.key || null, stored?.size || null,
        documentType,
        // A sub-contractor's invoice is a different kind of cost and must not
        // reach the price list, so it is labelled the moment it arrives. The
        // GST number decides that as reliably as the name does.
        await subcontractors.kindFor({ supplier, gstNumber }),
        gstNumber,
        // Dates only when real ones were read; the bill's due date goes to Xero.
        isoDate(req.body?.invoice_date),
        isoDate(req.body?.due_date),
        // The document's totals, where the script read them (billAutoSend).
        Number.isFinite(parseFloat(req.body?.document_total)) ? parseFloat(req.body.document_total) : null,
        Number.isFinite(parseFloat(req.body?.total_incl_gst)) ? parseFloat(req.body.total_incl_gst) : null,
      ]
    );

    // Remembered the same way a document confirmed on a job is, so the next
    // one from this supplier arrives already named.
    if (supplier) {
      await supplierMemory
        .learn({ supplier, gstNumber, readAs })
        .catch(() => {});
    }

    // Filed on arrival where the folders and the filing already done agree on
    // where it goes. Anything less certain keeps its suggestion and waits in
    // PDF Check — the folder is chosen, somebody just says yes.
    let filing = null;
    try {
      filing = await costFiling.fileScan(row.id);
    } catch (err) {
      // Never at the cost of the document itself: an invoice in the wrong
      // place is a nuisance, one that never arrived is a lost cost.
      console.error('[invoice-inbox] auto-file failed:', err.message);
    }
    res.status(201).json({ ...row, filing });
  } catch (err) {
    console.error('Invoice inbox save error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Things we have bought that the price list has never heard of, while they
// are still sitting in PDF Check.
//
// Filing a document already adds its unknown lines automatically, under
// Supplier Purchases, named whatever the supplier called them. That is the
// right default for the hundred things nobody will ever quote. It is the
// wrong one for the few that matter, which want a proper name, the right
// category, and a decision about whether they are a material or a tool.
//
// So this is the chance to do it properly: everything new that is waiting,
// before it is filed, with what it cost and what it would sell for.
router.get('/new-lines', authenticate, async (req, res) => {
  try {
    const { rows: scans } = await pool.query(
      `SELECT id, supplier, invoice_number, document_type, parsed_items, cost_kind,
              COALESCE(invoice_date, created_at::date) AS dated
         FROM job_cost_scans
        WHERE status = 'unmatched'
          AND COALESCE(document_type, 'invoice') <> 'credit_note'
          -- A sub-contractor's lines are labour on one job and never belong
          -- on the price list, so they are not offered here either.
          AND COALESCE(cost_kind, 'material') <> 'subcontractor'
        ORDER BY created_at DESC`
    );

    // Every usable line off every waiting document, tagged with where it came
    // from so the screen can say "seen on 3 documents".
    const lines = [];
    for (const s of scans) {
      for (const item of s.parsed_items || []) {
        const cost = Math.round(Number(item.unit_price || 0) * 100);
        if (!looksLikeAProduct(item.description) || cost < 1) continue;
        lines.push({
          description: String(item.description).trim(),
          sku: item.sku || null,
          supplier: s.supplier || null,
          cost_cents: cost,
          scan_id: s.id,
          invoice_number: s.invoice_number,
          dated: s.dated,
        });
      }
    }

    // Grouped by the shared rule before anything is looked up, so the same
    // bracket on four invoices is one row rather than four.
    const groups = groupSame(lines, {
      skuOf: l => l.sku, nameOf: l => l.description, supplierOf: l => l.supplier,
    });

    // The ones somebody has already said are not products.
    const { rows: ignored } = await pool.query(
      'SELECT LOWER(TRIM(description)) AS d FROM price_list_ignored_lines');
    const dismissed = new Set(ignored.map(r => r.d));

    const out = [];
    for (const group of groups.values()) {
      const newest = group[0];
      if (dismissed.has(newest.description.trim().toLowerCase())) continue;
      const { product } = await matchProduct(
        { sku: newest.sku, name: newest.description, supplier: newest.supplier, alsoDescription: true });
      if (product) continue;      // already on the price list, nothing to do
      out.push({
        description: newest.description,
        sku: usableSku(newest.sku) ? String(newest.sku).trim() : null,
        supplier: newest.supplier,
        cost_cents: newest.cost_cents,
        sell_cents: sellFrom(newest.cost_cents, DEFAULT_MARKUP),
        markup_pct: Math.round(DEFAULT_MARKUP * 100),
        times_seen: group.length,
        documents: [...new Set(group.map(l => l.invoice_number).filter(Boolean))].slice(0, 4),
        scan_id: newest.scan_id,
        last_seen: newest.dated,
      });
    }

    out.sort((a, b) => b.times_seen - a.times_seen || b.cost_cents - a.cost_cents);
    res.json({ lines: out, documents_read: scans.length });
  } catch (err) {
    console.error('[invoice-inbox] new lines failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Where each line went ─────────────────────────────────────────────────────

// One document's lines, with what has been decided about each.
router.get('/:id/lines', authenticate, async (req, res) => {
  try {
    const { rows: [scan] } = await pool.query(
      `SELECT id, supplier, invoice_number, parsed_items, cost_kind, placement_required, status
         FROM job_cost_scans WHERE id = $1`,
      [req.params.id]
    );
    if (!scan) return res.status(404).json({ error: 'Not found' });

    const lines = linePlacement.placeableLines(scan.parsed_items, looksLikeAProduct);
    const { rows: placed } = await pool.query(
      `SELECT p.*, l.name AS location_name, j.job_number, j.external_ref, pr.name AS product_name,
              pr.stock_kind,
              CASE WHEN sp.id IS NOT NULL THEN sp.name || ' › ' || sc.name ELSE sc.name END AS spend_category_path
         FROM scan_line_placements p
         LEFT JOIN stock_locations l ON l.id = p.location_id
         LEFT JOIN jobs j ON j.id = p.job_id
         LEFT JOIN products pr ON pr.id = p.product_id
         LEFT JOIN spend_categories sc ON sc.id = p.spend_category_id
         LEFT JOIN spend_categories sp ON sp.id = sc.parent_id
        WHERE p.scan_id = $1`,
      [req.params.id]
    );
    const byIndex = new Map(placed.map(p => [p.line_index, p]));

    res.json({
      scan: {
        id: scan.id, supplier: scan.supplier, invoice_number: scan.invoice_number,
        cost_kind: scan.cost_kind, placement_required: scan.placement_required,
      },
      // Where this supplier's used-up lines went last time, offered as the
      // one-press answer. Null until somebody has chosen once.
      supplier_default: await spend.defaultForSupplier(scan.supplier),
      spend_categories: await spend.categories(),
      lines: lines.map(l => ({ ...l, placement: byIndex.get(l.index) || null })),
      ...await linePlacement.outstanding(scan.id, scan.parsed_items, looksLikeAProduct),
    });
  } catch (err) {
    console.error('[invoice-inbox] lines failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Place one line, or several in one go — which is what "everything else to the
// warehouse" on the screen sends.
router.post('/:id/lines/place', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const wanted = Array.isArray(req.body?.placements) ? req.body.placements : [req.body];
  if (!wanted.length) return res.status(400).json({ error: 'Nothing to place' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [scan] } = await client.query(
      `SELECT id, supplier, parsed_items, cost_kind FROM job_cost_scans WHERE id = $1 FOR UPDATE`,
      [req.params.id]
    );
    if (!scan) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Not found' });
    }

    const lines = linePlacement.placeableLines(scan.parsed_items, looksLikeAProduct);
    const done = [];

    for (const want of wanted) {
      const line = lines.find(l => l.index === Number(want.line_index));
      if (!line) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `There is no line ${want.line_index} on this document` });
      }
      const destination = want.destination;
      if (!['location', 'job', 'not_stock'].includes(destination)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Pick where the line went' });
      }
      if (destination === 'location') {
        const { rows } = await client.query(
          'SELECT id FROM stock_locations WHERE id = $1 AND is_active', [want.location_id]);
        if (!rows[0]) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'That stock location does not exist' });
        }
      }
      if (want.spend_category_id) {
        if (destination !== 'not_stock') {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Only a used-up line takes a spend category' });
        }
        const { rows } = await client.query(
          'SELECT id FROM spend_categories WHERE id = $1 AND is_active', [want.spend_category_id]);
        if (!rows[0]) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'That spend category does not exist' });
        }
      }
      if (destination === 'job') {
        const { rows } = await client.query('SELECT id FROM jobs WHERE id = $1', [want.job_id]);
        if (!rows[0]) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'That job does not exist' });
        }
      }
      done.push(await linePlacement.place(client, {
        scan, line, destination,
        locationId: want.location_id || null,
        jobId: want.job_id || null,
        stockKind: want.stock_kind === 'tool' ? 'tool' : 'material',
        note: want.note || null,
        userId: req.user.id,
        spendCategoryId: want.spend_category_id || null,
      }));
    }

    await client.query('COMMIT');
    const left = await linePlacement.outstanding(scan.id, scan.parsed_items, looksLikeAProduct);
    // The array is `placements`, not `placed`: `placed` is the count of how
    // many of the document's lines are now settled, and one name for both is
    // how the array quietly became a number.
    res.status(201).json({ placements: done, ...left });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[invoice-inbox] place failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  } finally { client.release(); }
});

// Undo one, and undo what it did.
router.delete('/:id/lines/:index/place', authenticate, requireRole('admin', 'office'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const undone = await linePlacement.unplace(client, {
      scanId: req.params.id, lineIndex: Number(req.params.index),
    });
    await client.query('COMMIT');
    if (!undone) return res.status(404).json({ error: 'That line was not placed' });
    res.json({ undone: undone.description, was: undone.destination });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[invoice-inbox] unplace failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  } finally { client.release(); }
});

// Saying a line is not a product, and never will be.
//
// Admin only: it is a decision about the price list rather than about one
// document, and it holds for every invoice that ever carries those words
// again.
router.post('/new-lines/dismiss', authenticate, requireRole('admin'), async (req, res) => {
  const description = String(req.body?.description || '').trim();
  if (!description) return res.status(400).json({ error: 'Which line?' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO price_list_ignored_lines (description, sku, supplier, dismissed_by)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (LOWER(TRIM(description))) DO NOTHING
       RETURNING id`,
      [description, req.body?.sku || null, req.body?.supplier || null, req.user.id]
    );
    res.status(201).json({ dismissed: description, already: rows.length === 0 });
  } catch (err) {
    console.error('[invoice-inbox] dismiss failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Changing your mind. Not on a screen anywhere yet, but the row has to be
// removable or a mis-press is permanent.
router.delete('/new-lines/dismiss', authenticate, requireRole('admin'), async (req, res) => {
  const description = String(req.body?.description || req.query?.description || '').trim();
  if (!description) return res.status(400).json({ error: 'Which line?' });
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM price_list_ignored_lines WHERE LOWER(TRIM(description)) = LOWER(TRIM($1))',
      [description]
    );
    res.json({ restored: rowCount > 0 });
  } catch (err) {
    console.error('[invoice-inbox] undismiss failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// A document scanned in from PDF Check itself.
//
// Everything in this inbox used to arrive one way: the Apps Script reading
// office@, which means a receipt handed over on site had to be emailed in and
// waited for. This is the same thing done by hand — read the document, put it
// in the inbox — and it comes out looking exactly like one that arrived by
// email, so it links to a job, files to a folder or goes to the Hub by the
// routes that already exist.
router.post('/upload', authenticate, async (req, res) => {
  const { filename, mime_type, data_base64 } = req.body || {};
  if (!data_base64 || !mime_type) return res.status(400).json({ error: 'file data required' });

  try {
    const scan = await extractLineItems({
      base64: data_base64, mimeType: mime_type,
      knownSuppliers: await supplierMemory.knownSuppliers(),
    });
    // The GST number says who sent it where the name was read badly or only
    // ever appears as a logo.
    const known = await supplierMemory.resolve({
      supplier: scan.supplier, gstNumber: scan.supplier_gst_number,
    });
    const supplier = known || scan.supplier || null;

    const stored = await fileStore.storeDataUrl({
      prefix: 'cost-scans/inbox',
      filename: filename || `${scan.invoice_number || 'receipt'}.pdf`,
      dataUrl: data_base64,
    });

    const { rows: [row] } = await pool.query(
      `INSERT INTO job_cost_scans
         (document_base64, mime_type, supplier, invoice_number, invoice_date, parsed_items,
          status, storage_key, size_bytes, document_type, supplier_gst_number, cost_kind,
          gst_treatment, due_date, document_total, total_incl_gst)
       VALUES ($1,$2,$3,$4,$5,$6,'unmatched',$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING id, supplier, invoice_number, detected_job_number, created_at`,
      [
        stored ? null : data_base64,
        mime_type,
        supplier,
        scan.invoice_number || null,
        /^\d{4}-\d{2}-\d{2}$/.test(String(scan.invoice_date || '')) ? scan.invoice_date : null,
        JSON.stringify(scan.items || []),
        stored?.key || null, stored?.size || null,
        scan.document_type === 'credit_note' ? 'credit_note' : 'invoice',
        scan.supplier_gst_number || null,
        await subcontractors.kindFor({ supplier, gstNumber: scan.supplier_gst_number }),
        scan.gst_treatment || 'exclusive',
        isoDate(scan.due_date),
        scan.document_total ?? null, scan.total_incl_gst ?? null,
      ]
    );

    // Remembered the same way a document confirmed on a job is, so the next
    // one from this supplier arrives already named.
    if (supplier) {
      await supplierMemory.learn({
        supplier, gstNumber: scan.supplier_gst_number, readAs: scan.supplier,
      }).catch(() => {});
    }

    res.status(201).json({
      ...row,
      items_found: (scan.items || []).length,
      supplier_recognised: !!known && known !== scan.supplier,
    });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[invoice-inbox] upload failed:', err.message);
    res.status(500).json({ error: err.message || 'Could not read that document' });
  }
});

// Correct what the reader pulled off the PDF. Saved back onto the scan rather
// than held in the browser, so an invoice can be fixed now and linked later —
// and so filing it to a folder, which reads the same field, gets the corrected
// figures too.
// Fixing what the reader made of a document.
//
// Everything in the app is held GST-exclusive, because that is what a cost
// is and what a margin is worked out from. A receipt from a supermarket or a
// hardware counter prints the other kind, and when the reader takes those
// figures as ex-GST every line is 15% too high — which somebody then has to
// put right by dividing each one by 1.15 on a calculator.
//
// So the editor says which kind the figures it is sending are, and the sum is
// done here. One place, one rounding, and the document is marked with how it
// was read.
const GST_RATE = 0.15;

router.put('/:id/items', authenticate, async (req, res) => {
  const { items, prices_include_gst } = req.body;
  if (!Array.isArray(items)) return res.status(400).json({ error: 'items must be a list' });
  const inclusive = prices_include_gst === true;

  const cleaned = [];
  for (const raw of items) {
    const description = String(raw?.description || '').trim();
    if (!description) return res.status(400).json({ error: 'Every line needs a description' });
    const quantity = parseFloat(raw?.quantity);
    const unitPrice = parseFloat(raw?.unit_price);
    if (!Number.isFinite(unitPrice)) return res.status(400).json({ error: `"${description}" needs a unit price` });
    cleaned.push({
      description: description.slice(0, 255),
      // Quantity is a magnitude; a credit is carried as a negative unit price,
      // matching how the scanner normalises them.
      quantity: Math.max(0.01, Math.abs(Number.isFinite(quantity) && quantity !== 0 ? quantity : 1)),
      // Rounded to the cent, because a price is money and a line carrying
      // 10.434782608695652 reads as a mistake wherever it is shown.
      unit_price: inclusive
        ? Math.round((unitPrice / (1 + GST_RATE)) * 100) / 100
        : unitPrice,
    });
  }

  try {
    const { rows } = await pool.query(
      `UPDATE job_cost_scans SET parsed_items = $1, gst_treatment = $2
       WHERE id = $3 AND status = 'unmatched'
       RETURNING id, parsed_items, gst_treatment`,
      [JSON.stringify(cleaned), inclusive ? 'inclusive' : 'exclusive', req.params.id]
    );
    // Once it's been linked or filed the figures are on the job, so editing
    // here would no longer change anything.
    if (!rows[0]) return res.status(404).json({ error: 'Not found, or it has already been linked or filed' });

    // The placements were against positions in the old list. After an edit
    // those positions mean different words, so they are undone rather than
    // left pointing at whatever now sits where they used to — which would be
    // stock received against the wrong product with nothing to say so.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: had } = await client.query(
        'SELECT line_index FROM scan_line_placements WHERE scan_id = $1', [req.params.id]);
      for (const row of had) {
        await linePlacement.unplace(client, { scanId: req.params.id, lineIndex: row.line_index });
      }
      await client.query('COMMIT');
      if (had.length) {
        console.log('[invoice-inbox] cleared %d placement(s) after a line edit', had.length);
      }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('[invoice-inbox] could not clear placements after edit:', e.message);
    } finally { client.release(); }
    res.json(rows[0]);
  } catch (err) {
    console.error('Invoice inbox item edit failed:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Link an inbox scan to a job and post its cost items
router.post('/:id/link', authenticate, async (req, res) => {
  const { job_id, items, gst_treatment } = req.body;
  if (!job_id) return res.status(400).json({ error: 'job_id required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Fetch the scan and update it to matched
    const { rows: [scan] } = await client.query(
      `UPDATE job_cost_scans
       SET job_id = $1, status = 'matched', gst_treatment = $2
       WHERE id = $3 AND status = 'unmatched'
       RETURNING *`,
      [job_id, gst_treatment || 'exclusive', req.params.id]
    );
    if (!scan) return res.status(404).json({ error: 'Inbox item not found' });

    // Use items from request, falling back to what Claude parsed originally
    const costItems = (items && items.length > 0) ? items : (scan.parsed_items || []);
    for (let i = 0; i < costItems.length; i++) {
      const { description, sku, quantity, unit_price } = costItems[i];
      await client.query(
        `INSERT INTO job_costs (job_id, scan_id, description, sku, quantity, unit_price, sort_order, cost_kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [job_id, scan.id, description, sku || null, quantity || 1, Math.round((unit_price || 0) * 100), i, scan.cost_kind]
      );
    }

    // Linking the whole document to a job is itself an answer for every line
    // on it: they all went to that job, and they are all now costs on it. So
    // they are recorded as placed, rather than the document being filed and
    // then asked where its lines went.
    for (let i = 0; i < costItems.length; i++) {
      await client.query(
        `INSERT INTO scan_line_placements
           (scan_id, line_index, description, quantity, destination, job_id, placed_by)
         VALUES ($1,$2,$3,$4,'job',$5,$6)
         ON CONFLICT (scan_id, line_index) DO NOTHING`,
        [scan.id, i, String(costItems[i].description || '').trim() || `Line ${i + 1}`,
         Number(costItems[i].quantity) || 1, job_id, req.user.id]
      );
    }

    await client.query('COMMIT');

    // Onto the price list, after the costs are safely committed. A document
    // linked to a job is buying materials for it — tools arrive by being filed
    // in the Tools folder instead.
    const added = await priceListIntake.intake({
      lines: costItems.map(i => ({
        description: i.description, sku: i.sku,
        cost_cents: Math.round(Number(i.unit_price || 0) * 100),
      })),
      supplier: scan.supplier,
      documentType: scan.document_type,
      costKind: scan.cost_kind,
    });

    // On a job now: to Xero by itself if its lines add up (services/billAutoSend.js).
    require('../services/billAutoSend').kick(req.params.id);
    res.json({ message: 'Linked successfully', items_posted: costItems.length, price_list: added });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// File an unmatched scan into an operating-cost folder. It leaves PDF Check
// and shows up under Reports → Costs → Operating Costs, keeping the line items
// Claude parsed so the document isn't just a PDF with no figures behind it.
router.post('/:id/file', authenticate, async (req, res) => {
  const { folder_id } = req.body;
  if (!folder_id) return res.status(400).json({ error: 'folder_id required' });
  try {
    const { rows: [folder] } = await pool.query('SELECT id FROM cost_folders WHERE id = $1', [folder_id]);
    if (!folder) return res.status(404).json({ error: 'Folder not found' });

    // The step this whole thing exists for. Filing into an operating-cost
    // folder turns the lines into a number in a report and nothing else, which
    // is exactly how a drill bought at Mitre 10 ends up in no van, no
    // warehouse and no tool register. So every line has to have been placed
    // first — unless this document predates the rule, in which case it is not
    // held up by it.
    const { rows: [waiting] } = await pool.query(
      `SELECT parsed_items, placement_required FROM job_cost_scans WHERE id = $1`,
      [req.params.id]
    );
    if (waiting?.placement_required) {
      const left = await linePlacement.outstanding(
        req.params.id, waiting.parsed_items, looksLikeAProduct);
      if (left.missing.length) {
        return res.status(409).json({
          error: `${left.missing.length} of ${left.total} line`
            + `${left.total === 1 ? '' : 's'} on this document ${left.missing.length === 1 ? 'has' : 'have'}`
            + ' nowhere to go yet. Say where each one went — a van, the warehouse, a job,'
            + ' or used up — and it can be filed.',
          needs_placement: true,
          ...left,
        });
      }
    }

    const { rows } = await pool.query(
      `UPDATE job_cost_scans
       SET folder_id = $1, status = 'filed'
       WHERE id = $2 AND status = 'unmatched'
       RETURNING id, supplier, invoice_number, folder_id, document_type, parsed_items, cost_kind`,
      [folder_id, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Inbox item not found' });

    // What was bought goes onto the price list — and where the folder is Tools,
    // it goes on as tools. That is the whole way a tool gets onto the price
    // list without anybody typing it in: buy it, file the invoice under Tools.
    const added = await priceListIntake.intakeFromScan(rows[0]);

    const { parsed_items, document_type, ...filed } = rows[0];
    res.json({ ...filed, price_list: added });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Into the Hub instead: a document we are keeping rather than a cost.
//
// A price list, a manual, an insurance certificate — they arrive in the same
// inbox as the invoices and are not costs at all. Filing one into an
// operating-cost folder was the only option and put it in a report it has no
// business being in.
//
// Nothing is charged, nothing reaches the price list, and the bytes are not
// copied into the database: the scan's own file is read out of the bucket and
// written back under the Hub's own prefix, so the two own their copies
// separately and deleting either leaves the other alone.
router.post('/:id/file-to-hub', authenticate, async (req, res) => {
  const { folder_id } = req.body || {};
  if (!folder_id) return res.status(400).json({ error: 'folder_id required' });
  try {
    const { rows: [folder] } = await pool.query(
      'SELECT id, name FROM hub_folders WHERE id = $1', [folder_id]);
    if (!folder) return res.status(404).json({ error: 'That Hub folder no longer exists' });

    const { rows: [scan] } = await pool.query(
      `SELECT id, supplier, invoice_number, mime_type, storage_key, document_base64, created_at
         FROM job_cost_scans WHERE id = $1 AND status = 'unmatched'`,
      [req.params.id]
    );
    if (!scan) return res.status(404).json({ error: 'Inbox item not found' });

    // Named for what it is rather than for the row it came from, because the
    // Hub lists it by filename and "scan" tells nobody anything.
    const stamp = new Date(scan.created_at).toISOString().slice(0, 10);
    const filename = `${[scan.supplier, scan.invoice_number].filter(Boolean).join(' ') || `Document ${stamp}`}.pdf`
      .replace(/[\\/:*?"<>|]/g, '-');

    let dataUrl;
    try {
      dataUrl = await fileStore.readDataUrl({ key: scan.storage_key, inline: scan.document_base64 });
    } catch {
      return res.status(404).json({ error: 'That document is no longer stored.' });
    }
    if (!dataUrl) return res.status(404).json({ error: 'That document has no file on it.' });

    const stored = await fileStore.storeDataUrl({
      prefix: `hub/${folder.id}`, filename, dataUrl,
    });
    const b64 = String(dataUrl).replace(/^data:[^;]+;base64,/, '');

    const { rows: [doc] } = await pool.query(
      `INSERT INTO hub_documents (folder_id, filename, mime_type, size_bytes,
                                  data_base64, storage_key, source_scan_id, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, folder_id, filename, size_bytes, created_at`,
      [folder.id, filename, scan.mime_type || 'application/pdf',
       stored?.size || Math.round((b64.length * 3) / 4),
       stored ? null : dataUrl, stored?.key || null, scan.id, req.user.id]
    );

    await pool.query(
      `UPDATE job_cost_scans
          SET hub_folder_id = $1, status = 'filed', filed_at = NOW(),
              filed_because = $2, suggested_folder_id = NULL
        WHERE id = $3`,
      [folder.id, `Filed to the Hub: ${folder.name}`, scan.id]
    );

    res.status(201).json({ document: doc, folder: { id: folder.id, name: folder.name } });
  } catch (err) {
    console.error('[invoice-inbox] file to hub failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Put away everything waiting that can be, and mark the rest with where it
// probably goes. Run when this is switched on, or after adding a folder that
// makes a backlog filable.
router.post('/file-waiting', authenticate, requireRole('admin', 'office'), async (req, res) => {
  try {
    res.json(await costFiling.fileWaiting({ limit: Number(req.body?.limit) || 500 }));
  } catch (err) {
    console.error('[invoice-inbox] file-waiting failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Putting one back, when the app filed it somewhere wrong.
//
// It returns to PDF Check rather than to another folder: the app has already
// had its guess, and the point of undoing is for a person to decide. The wrong
// answer stays recorded as the suggestion, so the next one like it is not
// filed the same way on the strength of a mistake.
router.post('/:id/unfile', authenticate, requireRole('admin', 'office'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      // The Hub link is cleared too, so a document put back is waiting in PDF
      // Check rather than in two places at once. The copy already in the Hub
      // stays: somebody filed it there on purpose, and a second thought about
      // this row is not a reason to delete it.
      `UPDATE job_cost_scans
          SET status = 'unmatched', folder_id = NULL, hub_folder_id = NULL,
              filed_automatically = false,
              filed_at = NULL, suggested_folder_id = folder_id,
              filed_because = 'Put back by hand after the app filed it'
        WHERE id = $1 AND status = 'filed'
        RETURNING id, supplier, invoice_number, suggested_folder_id`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'That document is not filed' });
    res.json(rows[0]);
  } catch (err) {
    console.error('[invoice-inbox] unfile failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Bulk delete — declared before /:id so "bulk-delete" isn't read as an id
router.post('/bulk-delete', authenticate, requireDeleter, async (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'ids required' });
  try {
    const { rows, rowCount } = await pool.query(
      `DELETE FROM job_cost_scans WHERE id = ANY($1::uuid[]) AND status = 'unmatched' RETURNING storage_key`,
      [ids]
    );
    for (const row of rows) {
      if (row.storage_key) await fileStore.deleteObject(row.storage_key);
    }
    res.json({ message: `Deleted ${rowCount} invoice${rowCount === 1 ? '' : 's'}`, deleted: rowCount });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Delete an inbox scan (not relevant to any job)
router.delete('/:id', authenticate, requireDeleter, async (req, res) => {
  try {
    const { rows, rowCount } = await pool.query(
      `DELETE FROM job_cost_scans WHERE id = $1 AND status = 'unmatched' RETURNING storage_key`,
      [req.params.id]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Not found' });
    if (rows[0].storage_key) await fileStore.deleteObject(rows[0].storage_key);
    res.json({ message: 'Deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
