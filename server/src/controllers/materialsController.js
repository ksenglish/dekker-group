// The Materials tab: what a job needs, and getting it ordered.
//
// The list is built when a quote is accepted (see services/jobMaterials). This
// is everything after that — correcting it, adding to it, and sending an order
// to a supplier as either a collection or a delivery.
const pool = require('../db/pool');
const { sendMail } = require('../utils/email');
const { OFFICE_RECORDS_EMAIL } = require('../utils/recordsEmail');
const { getDefaultTheme, getThemeById } = require('../utils/documentThemes');
const { findJobType } = require('../services/jobTypes');
const materials = require('../services/jobMaterials');
const { diagnose } = require('../services/materialsDiagnosis');
const supplierMemory = require('../services/supplierMemory');

const escapeHtml = s => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const jobLabel = j => j?.external_ref
  || (j?.job_number != null ? 'JB' + String(j.job_number).padStart(5, '0') : 'Job');

const fmtDate = d => (d
  ? new Date(String(d).length <= 10 ? `${d}T12:00:00` : d)
      .toLocaleDateString('en-NZ', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  : null);

const qty = v => {
  const n = parseFloat(v) || 0;
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
};

// A unit is worth printing when it tells the supplier something. "280 m" and
// "4 sheets" do; "280 each" does not — the number already said it, and on an
// order form the word is in the way of the number.
const FILLER_UNITS = new Set(['each', 'ea', 'ea.', 'item', 'items', 'unit', 'units', 'pc', 'pcs', 'qty', 'no', 'no.']);
const unitWord = u => {
  const s = String(u || '').trim();
  return s && !FILLER_UNITS.has(s.toLowerCase()) ? s : '';
};
const qtyWithUnit = (q, u) => `${qty(q)}${unitWord(u) ? ` ${unitWord(u)}` : ''}`;

const isEmail = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
// One address or several, however they were separated — a comma, a semicolon
// or a new line are all things people type into a list of addresses.
const splitEmails = v => (Array.isArray(v) ? v : String(v || '').split(/[,;\s]+/))
  .map(e => String(e).trim()).filter(Boolean);

// The people on this job, for the order form to offer as the site contact
// rather than have somebody type a name and go hunting for a mobile number.
// Both the team on the job and anyone booked onto it, since a job often gets
// scheduled to someone who was never added to its team.
async function teamFor(jobId) {
  const { rows } = await pool.query(
    `SELECT DISTINCT u.id, u.name, u.mobile
       FROM users u
      WHERE u.is_active IS NOT FALSE
        AND (u.id IN (SELECT user_id FROM job_technicians WHERE job_id = $1)
          OR u.id IN (SELECT user_id FROM schedules WHERE job_id = $1))
      ORDER BY u.name`,
    [jobId]
  );
  return rows.map(u => ({ id: u.id, name: u.name, phone: u.mobile || '' }));
}

async function jobFor(jobId) {
  const { rows: [job] } = await pool.query(
    `SELECT j.id, j.job_number, j.external_ref, j.description, j.type,
            j.job_contact, j.job_contact_phone, j.job_contact_mobile,
            COALESCE(s.address, j.site_address) AS site_address,
            c.name AS customer_name
       FROM jobs j
       LEFT JOIN customers c ON c.id = j.customer_id
       LEFT JOIN customer_sites s ON s.id = j.site_id
      WHERE j.id = $1`,
    [jobId]
  );
  return job || null;
}

// ── The list ─────────────────────────────────────────────────────────────────

async function list(req, res) {
  try {
    const job = await jobFor(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const [groups, team, { rows: orders }] = await Promise.all([
      materials.listForJob(req.params.id),
      teamFor(req.params.id),
      pool.query(
        `SELECT o.*, u.name AS sent_by_name,
                (SELECT COUNT(*)::int FROM material_order_lines l WHERE l.order_id = o.id) AS line_count
           FROM material_orders o
           LEFT JOIN users u ON u.id = o.sent_by
          WHERE o.job_id = $1
          ORDER BY o.created_at DESC`,
        [req.params.id]
      ),
    ]);
    res.json({
      job: {
        id: job.id, number: jobLabel(job), site_address: job.site_address || '',
        customer_name: job.customer_name || '',
        contact_name: job.job_contact || '', contact_phone: job.job_contact_mobile || job.job_contact_phone || '',
      },
      groups,
      orders,
      // Who could stand at the gate when the truck arrives.
      team,
      // Only when there is nothing to show. An empty list has several quite
      // different causes that look identical on screen, and saying which one
      // this is saves somebody going to read the database to find out.
      empty_because: groups.length ? null : await diagnose(req.params.id),
    });
  } catch (err) { console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' }); }
}

// Rebuilding from the accepted quotes on this job. Anything added by hand, and
// anything already ordered, is left exactly where it is.
async function regenerate(req, res) {
  try {
    const { rows: quotes } = await pool.query(
      `SELECT id FROM quotes WHERE job_id = $1 AND status = 'accepted' ORDER BY created_at`,
      [req.params.id]
    );
    if (!quotes.length) {
      return res.status(400).json({ error: 'No accepted quote on this job to build a list from' });
    }
    let added = 0, kept = 0;
    for (const q of quotes) {
      const r = await materials.syncFromQuote(q.id, req.params.id);
      added += r.added; kept += r.kept;
    }
    res.json({ added, kept, quotes: quotes.length });
  } catch (err) { console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' }); }
}

async function addItem(req, res) {
  const { description, supplier, unit, quantity, product_id, notes } = req.body || {};
  if (!String(description || '').trim()) return res.status(400).json({ error: 'Give the material a description' });
  const q = Number(quantity === undefined ? 1 : quantity);
  if (!Number.isFinite(q) || q <= 0) return res.status(400).json({ error: 'Quantity must be more than zero' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Split the same way a quote's lines are: three in the warehouse and a
    // line for five lands as three to collect and two to buy, however the
    // line got here. Typed in by hand is not a reason to order what is
    // already on the shelf.
    const parts = await materials.splitAgainstStock(client, req.params.id, [{
      product_id: product_id || null,
      description: String(description).trim(),
      supplier: supplier?.trim() || null,
      unit: unit?.trim() || null,
      quantity: q,
      notes: notes?.trim() || null,
    }]);
    const { rows: [{ next }] } = await client.query(
      'SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM job_materials WHERE job_id = $1',
      [req.params.id]
    );
    const written = [];
    for (const [i, part] of parts.entries()) {
      const { rows: [row] } = await client.query(
        `INSERT INTO job_materials (job_id, product_id, description, supplier, unit, quantity,
                                    source, notes, sort_order, stock_source, stock_location_id)
         VALUES ($1,$2,$3,$4,$5,$6,'manual',$7,$8,$9,$10)
         RETURNING *`,
        [req.params.id, part.product_id, part.description, part.supplier, part.unit,
         part.quantity, part.notes, Number(next) + i, part.stock_source, part.stock_location_id]
      );
      written.push(row);
    }
    await client.query('COMMIT');
    res.status(201).json(written[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' });
  } finally { client.release(); }
}

async function updateItem(req, res) {
  const { description, supplier, unit, quantity, status, notes } = req.body || {};
  if (description !== undefined && !String(description).trim()) {
    return res.status(400).json({ error: 'Give the material a description' });
  }
  const q = quantity === undefined ? null : Number(quantity);
  if (q !== null && (!Number.isFinite(q) || q <= 0)) {
    return res.status(400).json({ error: 'Quantity must be more than zero' });
  }
  if (status !== undefined && !['needed', 'ordered', 'received', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'That is not a status a material can be in' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE job_materials
          SET description = COALESCE($1, description),
              supplier    = COALESCE($2, supplier),
              unit        = COALESCE($3, unit),
              quantity    = COALESCE($4, quantity),
              status      = COALESCE($5, status),
              notes       = COALESCE($6, notes),
              updated_at  = NOW()
        WHERE id = $7 AND job_id = $8
        RETURNING *`,
      [description === undefined ? null : String(description).trim(),
       supplier === undefined ? null : (supplier?.trim() || null),
       unit === undefined ? null : (unit?.trim() || null),
       q, status || null, notes === undefined ? null : (notes?.trim() || null),
       req.params.materialId, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'That material is not on this job' });
    res.json(rows[0]);
  } catch (err) { console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' }); }
}

// Putting somebody's name against the things that cannot be ordered.
//
// Top soil, metal, a load of bark: somebody drives in and gets it on the day.
// This is not an order and does not pretend to be one — nothing is emailed —
// it is the list saying who is seeing to it, so the line stops reading as
// something the office still has to send.
async function assignPickup(req, res) {
  const { material_ids, user_id } = req.body || {};
  const ids = Array.isArray(material_ids) ? material_ids.filter(Boolean) : [];
  if (!ids.length) return res.status(400).json({ error: 'Choose at least one material' });

  try {
    if (user_id) {
      const { rows } = await pool.query(
        'SELECT id FROM users WHERE id = $1 AND is_active IS NOT FALSE', [user_id]);
      if (!rows[0]) return res.status(400).json({ error: 'That is not somebody who can pick it up' });
    }
    // Only lines that are still waiting on something. One already on an
    // order is the office's to undo first, or the crew is told two different
    // stories about the same line.
    const { rows } = await pool.query(
      `UPDATE job_materials
          SET pickup_user_id = $1, updated_at = NOW()
        WHERE job_id = $2 AND id = ANY($3::uuid[]) AND status = 'needed'
        RETURNING id`,
      [user_id || null, req.params.id, ids]
    );
    res.json({ updated: rows.length });
  } catch (err) {
    console.error('[materials] pickup failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
}

async function removeItem(req, res) {
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM job_materials WHERE id = $1 AND job_id = $2', [req.params.materialId, req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'That material is not on this job' });
    res.json({ ok: true });
  } catch (err) { console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' }); }
}

// ── Suppliers ────────────────────────────────────────────────────────────────
// Only what is needed to send an order: where to email it, and the account to
// quote. The name itself comes off the product.

async function listSuppliers(req, res) {
  try {
    // Scanned documents counted alongside, so the Settings page can say which
    // suppliers the scanner is actually meeting and which it cannot name.
    const { rows } = await pool.query(
      `SELECT s.*,
              (SELECT COUNT(*)::int FROM job_cost_scans c
                WHERE LOWER(TRIM(c.supplier)) = LOWER(TRIM(s.name))) AS document_count
         FROM suppliers s ORDER BY s.name`);
    res.json(rows);
  } catch (err) { console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' }); }
}

// What the scanner could not name, and whether anything can be done about it.
//
// A document with no supplier but a GST number on it is one entry in Settings
// away from being named. One with neither is not: nothing on it says who sent
// it, and only a person reading it can say. Worth telling the two apart
// rather than leaving somebody to guess why the count will not come down.
async function unnamedDocuments(req, res) {
  try {
    const { rows: [counts] } = await pool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE supplier_gst_number IS NOT NULL
                                 AND TRIM(supplier_gst_number) <> '')::int AS with_gst
         FROM job_cost_scans
        WHERE supplier IS NULL OR TRIM(supplier) = ''`);
    // The numbers themselves, so a person can see what to enter against whom.
    const { rows: numbers } = await pool.query(
      `SELECT supplier_gst_number AS gst_number, COUNT(*)::int AS documents,
              MAX(created_at) AS last_seen
         FROM job_cost_scans
        WHERE (supplier IS NULL OR TRIM(supplier) = '')
          AND supplier_gst_number IS NOT NULL AND TRIM(supplier_gst_number) <> ''
        GROUP BY supplier_gst_number
        ORDER BY COUNT(*) DESC
        LIMIT 20`);
    res.json({ ...counts, without_gst: counts.total - counts.with_gst, numbers });
  } catch (err) { console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' }); }
}

// Apply what is known now to the documents already in.
async function nameExistingDocuments(req, res) {
  try {
    res.json(await supplierMemory.applyToExisting());
  } catch (err) { console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' }); }
}

async function saveSupplier(req, res) {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Which supplier?' });
  const email = String(req.body?.email || '').trim();
  if (email && !isEmail(email)) {
    return res.status(400).json({ error: 'That does not look like an email address' });
  }
  // The others an order must also reach. The main address is not repeated here
  // even if somebody types it twice.
  const extras = splitEmails(req.body?.order_emails);
  const badExtra = extras.find(e => !isEmail(e));
  if (badExtra) return res.status(400).json({ error: `"${badExtra}" does not look like an email address` });
  const orderEmails = [...new Set(extras.map(e => e.toLowerCase()))]
    .filter(e => e !== email.toLowerCase());

  // Only the fields that were actually sent are written. The order screen saves
  // an address and nothing else, and must not wipe the account number somebody
  // set up in Settings; the Settings form sends every field, so clearing one
  // there really does clear it.
  const sent = {};
  if (req.body?.email !== undefined) sent.email = email || null;
  // gst_number is how the scanner recognises this supplier's documents when
  // the name on them is only a logo — see migration 124.
  for (const k of ['phone', 'account_ref', 'notes', 'contact_name', 'gst_number']) {
    if (req.body?.[k] !== undefined) sent[k] = String(req.body[k] ?? '').trim() || null;
  }
  if (req.body?.order_emails !== undefined) sent.order_emails = orderEmails;

  const cols = Object.keys(sent);
  const values = [name, ...cols.map(k => sent[k])];
  try {
    const { rows: [row] } = await pool.query(
      `INSERT INTO suppliers (name${cols.map(c => `, ${c}`).join('')})
       VALUES ($1${cols.map((_, i) => `, $${i + 2}`).join('')})
       ON CONFLICT (LOWER(name)) DO UPDATE
          SET updated_at = NOW()${cols.map(c => `, ${c} = EXCLUDED.${c}`).join('')}
       RETURNING *`,
      values
    );
    res.json(row);
  } catch (err) { console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' }); }
}

// Every table that holds a supplier's name as text rather than as a reference.
// Merging has to reach all of them, or the price list and the invoices end up
// disagreeing about who sold us something.
const SUPPLIER_NAME_COLUMNS = [
  ['products', 'supplier'],
  ['job_materials', 'supplier'],
  ['material_orders', 'supplier'],
  ['job_cost_scans', 'supplier'],
  ['supplier_identities', 'supplier'],
];

// Bunnings, Bunnings Limited and Bunnings Trade are one supplier with three
// spellings, and until they are one name the price list has three of every
// product and an order goes to whichever address happened to be saved.
//
// Merging picks the name to keep and rewrites the others to it everywhere.
// Contact details fill in rather than fight: a field the kept supplier has is
// left alone, one it is missing is taken from whichever of the others has it,
// and the addresses an order goes to are pooled.
//
// The old spellings are remembered as aliases, so an invoice that still says
// "BUNNINGS TRADE" is filed under the kept name instead of starting the whole
// thing again.
async function mergeSuppliers(req, res) {
  const keep = String(req.body?.keep || '').trim();
  const fold = s => String(s || '').trim().toLowerCase();
  const merge = [...new Set((Array.isArray(req.body?.merge) ? req.body.merge : [])
    .map(n => String(n || '').trim()).filter(Boolean)
    .filter(n => fold(n) !== fold(keep)))];

  if (!keep) return res.status(400).json({ error: 'Which name should be kept?' });
  if (!merge.length) return res.status(400).json({ error: 'Choose at least one supplier to merge in' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // The details held against the names being merged away, so anything the
    // kept one is missing can be taken from them.
    const { rows: losing } = await client.query(
      `SELECT * FROM suppliers WHERE LOWER(name) = ANY($1::text[]) ORDER BY updated_at DESC`,
      [merge.map(fold)]
    );
    const { rows: [kept] } = await client.query(
      'SELECT * FROM suppliers WHERE LOWER(name) = LOWER($1)', [keep]);

    const firstOf = f => kept?.[f] || losing.map(l => l[f]).find(Boolean) || null;
    const pooled = [...new Set([
      ...(kept?.order_emails || []),
      ...losing.flatMap(l => l.order_emails || []),
      // An address that was the main one for a name being merged away is still
      // an address that supplier wants orders at.
      ...losing.map(l => l.email).filter(Boolean),
    ].map(e => e.toLowerCase()))];
    const mainEmail = firstOf('email');

    await client.query(
      `INSERT INTO suppliers (name, email, phone, account_ref, notes, contact_name, order_emails)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (LOWER(name)) DO UPDATE
          SET email = EXCLUDED.email, phone = EXCLUDED.phone,
              account_ref = EXCLUDED.account_ref, notes = EXCLUDED.notes,
              contact_name = EXCLUDED.contact_name, order_emails = EXCLUDED.order_emails,
              updated_at = NOW()`,
      [keep, mainEmail, firstOf('phone'), firstOf('account_ref'), firstOf('notes'),
       firstOf('contact_name'),
       pooled.filter(e => e !== String(mainEmail || '').toLowerCase())]
    );

    // The name itself, everywhere it is written down.
    const moved = {};
    for (const [table, column] of SUPPLIER_NAME_COLUMNS) {
      const { rowCount } = await client.query(
        `UPDATE ${table} SET ${column} = $1 WHERE LOWER(${column}) = ANY($2::text[])`,
        [keep, merge.map(fold)]
      );
      if (rowCount) moved[table] = rowCount;
    }

    await client.query(
      'DELETE FROM suppliers WHERE LOWER(name) = ANY($1::text[])', [merge.map(fold)]);
    await client.query('COMMIT');

    // Outside the transaction: teaching the scanner an alias is worth having
    // but never worth failing the merge over.
    for (const old of merge) {
      await supplierMemory.learn({ supplier: keep, readAs: old }).catch(() => {});
    }

    res.json({ ok: true, keep, merged: merge, moved });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[materials] merge failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  } finally { client.release(); }
}

// Removing a supplier takes away the contact details, nothing else. The orders
// already sent keep their own copy of where they went, and the products keep
// the supplier's name — that comes off the product, not from here.
async function removeSupplier(req, res) {
  try {
    const { rowCount } = await pool.query('DELETE FROM suppliers WHERE id = $1', [req.params.supplierId]);
    if (!rowCount) return res.status(404).json({ error: 'No such supplier' });
    res.json({ ok: true });
  } catch (err) { console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' }); }
}

// ── Ordering ─────────────────────────────────────────────────────────────────

// The chosen materials, with the product behind each one. A supplier matches
// an order against their own catalogue, so the code they know it by goes on
// the order next to the name.
async function orderLines(jobId, ids) {
  const { rows } = await pool.query(
    `SELECT m.id, m.description, m.unit, m.quantity,
            COALESCE(p.name, m.description) AS product_name, p.sku
       FROM job_materials m
       LEFT JOIN products p ON p.id = m.product_id
      WHERE m.job_id = $1 AND m.id = ANY($2::uuid[])
      ORDER BY m.sort_order, m.created_at`,
    [jobId, ids]
  );
  return rows;
}

function orderEmail({ job, order, lines, theme }) {
  const collect = order.method === 'collect';
  // Into our own yard, to go out to the job later. It is a delivery as far as
  // the supplier is concerned; it is the address that makes it different.
  const depot = order.method === 'depot';
  const label = jobLabel(job);
  const title = collect ? 'Click & Collect order'
    : depot ? 'Supplier order' : 'Delivery request';

  // The product as the supplier knows it — their own code first where we hold
  // one, since that is what they pick off a shelf — then the name, then the
  // number wanted. The unit only appears when it means something: "280 each"
  // is a worse line on an order form than "280".
  const rows = lines.map(l => `
    <tr>
      <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;">
        ${l.sku ? `<span style="font-family:monospace;color:#475569;">${escapeHtml(l.sku)}</span><br>` : ''}
        ${escapeHtml(l.product_name || l.description)}
      </td>
      <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;text-align:right;white-space:nowrap;font-weight:700;">
        ${escapeHtml(qty(l.quantity))}${unitWord(l.unit) ? `<span style="font-weight:400;color:#475569;"> ${escapeHtml(unitWord(l.unit))}</span>` : ''}
      </td>
    </tr>`).join('');

  // The job number is the reference. There used to be an order number of our
  // own above it, which meant a supplier ringing up about an order had two
  // numbers to choose between and we had two to look up — and only one of
  // them means anything to anybody outside this office.
  const detail = [
    ['Job number', label],
    // "As soon as possible" rather than a blank line or a date nobody meant.
    // A depot order has no crew standing waiting, so inventing a Thursday for
    // it teaches the supplier that our dates are decoration.
    [collect ? 'Collection date' : 'Delivery date',
      order.required_asap ? 'As soon as possible' : fmtDate(order.required_date)],
    // Where it goes, and only where it goes. A collection goes nowhere — they
    // hold it at the branch. A depot order goes to our own yard, which is why
    // this says "Send it to" there rather than labelling our address as a
    // delivery address. The customer's address appears on neither: a supplier
    // handing a pallet over a trade counter has no business knowing whose
    // house it is going to, and the job number is the reference for all three.
    collect ? null : [depot ? 'Send it to' : 'Deliver to', order.deliver_to],
    [collect ? 'Collecting' : depot ? 'Who to ask for' : 'Site contact',
      [order.contact_name, order.contact_phone].filter(Boolean).join(' · ')],
    ['Account', theme?.accountRef || null],
  ].filter(r => r && r[1]);

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;color:#0f172a;">
      <p style="margin:0 0 4px;font-size:18px;font-weight:700;">${escapeHtml(title)}</p>
      <p style="margin:0 0 16px;color:#475569;font-size:14px;">
        From ${escapeHtml(theme?.companyName || 'Dekker Group')}${theme?.gstNumber ? ` · GST ${escapeHtml(theme.gstNumber)}` : ''}
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="font-size:14px;margin:0 0 16px;">
        ${detail.map(([k, v]) => `<tr>
          <td style="padding:3px 14px 3px 0;color:#64748b;white-space:nowrap;">${escapeHtml(k)}</td>
          <td style="padding:3px 0;">${escapeHtml(v)}</td></tr>`).join('')}
      </table>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;font-size:14px;">
        <tr style="background:#f1f5f9;">
          <th align="left" style="padding:7px 10px;font-size:12px;letter-spacing:0.04em;">PRODUCT</th>
          <th align="right" style="padding:7px 10px;font-size:12px;letter-spacing:0.04em;">QUANTITY</th>
        </tr>
        ${rows}
      </table>
      ${order.instructions ? `<p style="margin:16px 0 0;font-size:14px;"><strong>Notes:</strong><br>${escapeHtml(order.instructions).replace(/\n/g, '<br>')}</p>` : ''}
      <p style="margin:20px 0 0;font-size:13px;color:#475569;">
        Please reply to confirm${collect ? ' when this is ready to collect' : depot ? ' the order' : ' the delivery'}. Thank you.
      </p>
      ${theme?.contactDetails ? `<p style="margin:16px 0 0;font-size:12px;color:#94a3b8;">${escapeHtml(theme.contactDetails).replace(/\n/g, '<br>')}</p>` : ''}
    </div>`;

  const text = [
    title,
    `From ${theme?.companyName || 'Dekker Group'}`,
    '',
    ...detail.map(([k, v]) => `${k}: ${v}`),
    '',
    ...lines.map(l => `- ${qtyWithUnit(l.quantity, l.unit)} × ${l.sku ? `[${l.sku}] ` : ''}${l.product_name || l.description}`),
    order.instructions ? `\nNotes: ${order.instructions}` : '',
    '',
    `Please reply to confirm${collect ? ' when this is ready to collect' : depot ? ' the order' : ' the delivery'}. Thank you.`,
  ].filter(v => v !== undefined).join('\n');

  // The job number is the order number, and on a collection or an order into
  // our own yard it is the whole reference. The customer's street used to ride
  // along in the subject of all three — handy for a driver who has to find the
  // place, and nobody else's business. A delivery is the one that has to find
  // the place.
  const street = !collect && !depot && job.site_address
    ? ` — ${String(job.site_address).split(',')[0]}` : '';
  const subject = `${title} — ${label}${street}`;
  return { subject, html, text };
}

async function createOrder(req, res) {
  const { method, material_ids, required_date, instructions, email_to,
          deliver_to, contact_name, contact_phone, supplier } = req.body || {};
  // Only into our own yard. A collection happens when somebody drives in, and
  // a site delivery has a crew expecting it — "whenever suits" to a site is how
  // a truck turns up to a locked gate.
  const asap = method === 'depot' && req.body?.required_asap === true;
  // Collected from the branch, delivered to site, or sent in to our own
  // yard to go out to the job later.
  if (!['collect', 'delivery', 'depot'].includes(method)) {
    return res.status(400).json({ error: 'An order is collected, delivered to site, or sent to the depot' });
  }
  const ids = Array.isArray(material_ids) ? material_ids.filter(Boolean) : [];
  if (!ids.length) return res.status(400).json({ error: 'Choose at least one material to order' });
  // More than one address is ordinary: a branch desk and a head-office account
  // both wanting the order.
  const typed = splitEmails(email_to);
  const bad = typed.find(e => !isEmail(e));
  if (bad) return res.status(400).json({ error: `"${bad}" does not look like an email address` });
  if (!typed.length) {
    return res.status(400).json({ error: 'An email address for the supplier is needed to send this' });
  }
  const to = typed.join(', ');
  if (!asap && required_date && !/^\d{4}-\d{2}-\d{2}$/.test(String(required_date))) {
    return res.status(400).json({ error: 'The date must be a real date' });
  }

  const client = await pool.connect();
  try {
    const job = await jobFor(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const lines = await orderLines(req.params.id, ids);
    if (!lines.length) return res.status(400).json({ error: 'None of those materials are on this job' });

    // The theme the job documents itself with, so an order looks like the
    // quote the supplier may already have seen.
    const type = await findJobType(job.type);
    const theme = type?.theme_id ? await getThemeById(type.theme_id) : await getDefaultTheme();

    // Addresses held against the supplier in Settings, so an order cannot go
    // out missing the branch that actually picks it.
    const { rows: [known] } = await pool.query(
      'SELECT order_emails FROM suppliers WHERE LOWER(name) = LOWER($1)',
      [String(supplier || '').trim()]
    );
    const supplierExtras = (known?.order_emails || []).filter(isEmail);

    await client.query('BEGIN');
    const { rows: [order] } = await client.query(
      `INSERT INTO material_orders
         (job_id, supplier, method, required_date, required_asap, deliver_to, contact_name, contact_phone,
          instructions, email_to, status, reference)
       VALUES ($1,$2,$3,$4,$10,$5,$6,$7,$8,$9,'draft',
               'MO-' || LPAD((SELECT COUNT(*) + 1 FROM material_orders)::text, 4, '0'))
       RETURNING *`,
      [req.params.id, String(supplier || '').trim() || 'Supplier', method,
       // Asked for as soon as possible, so there is no date to keep — and the
       // table refuses a row that claims both.
       asap ? null : (required_date || null),
       // A delivery goes to site; an order into our own yard goes to the yard,
       // and until now that address was thrown away here — so the preview on
       // screen showed the depot and the email that actually went out had no
       // address on it at all. A collection goes nowhere: they hold it.
       //
       // Deliberately never falls back to the job's site address on a depot
       // order. If the yard is not known, saying nothing beats telling a
       // supplier to deliver our stock to the customer's house.
       method === 'delivery' ? (deliver_to?.trim() || job.site_address || null)
         : method === 'depot' ? (deliver_to?.trim() || null)
           : null,
       // Only a delivery falls back to the job's own contact, because only a
       // delivery is about somebody meeting a truck at the customer's place.
       // Left blank on the other two it used to quietly become the customer:
       // a branch told to expect the homeowner at the trade counter, and a
       // depot order carrying the homeowner's mobile for a supplier to ring
       // about our own stock.
       contact_name?.trim() || (method === 'delivery' ? job.job_contact : null) || null,
       contact_phone?.trim()
         || (method === 'delivery' ? job.job_contact_mobile || job.job_contact_phone : null)
         || null,
       instructions?.trim() || null, to, asap]
    );
    for (const [i, l] of lines.entries()) {
      await client.query(
        `INSERT INTO material_order_lines (order_id, material_id, description, unit, quantity, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [order.id, l.id, l.description, l.unit, l.quantity, i]
      );
    }
    await client.query('COMMIT');

    // Sent after the order is safely saved: a mail server being down must not
    // lose the record of what was asked for.
    const { subject, html, text } = orderEmail({ job, order, lines, theme });
    let sent = false, error = null;
    try {
      // Everyone this supplier has said must receive an order, plus whatever
      // was typed on the form. The office copy goes bcc: it is our filing, not
      // something the supplier needs to see on the order.
      const recipients = [...new Set([...typed, ...supplierExtras].map(e => e.toLowerCase()))];
      await sendMail({ to: recipients, bcc: OFFICE_RECORDS_EMAIL, subject, html, text });
      sent = true;
    } catch (err) {
      error = err.message;
      console.error('[materials] order email failed:', err.message);
    }

    await pool.query(
      `UPDATE material_orders SET status = $1, sent_at = $2, sent_by = $3 WHERE id = $4`,
      [sent ? 'sent' : 'failed', sent ? new Date() : null, req.user?.id || null, order.id]
    );
    if (sent) {
      await pool.query(
        `UPDATE job_materials SET status = 'ordered', updated_at = NOW()
          WHERE id = ANY($1::uuid[]) AND status = 'needed'`,
        [lines.map(l => l.id)]
      );
    }

    res.status(201).json({
      order: { ...order, status: sent ? 'sent' : 'failed' },
      lines: lines.length, sent, error,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[materials] order failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  } finally { client.release(); }
}

// Undoing an order: the wrong method picked, the wrong supplier, the wrong job.
//
// The email cannot be unsent. All this does is put our own record straight —
// the order is marked cancelled and its materials go back to "To order" so
// they can be ordered properly. Whoever undoes it still has to ring the
// supplier, and the screen says so before they press it.
//
// A material already received is left alone: it is on site, whatever the
// paperwork says about the order that brought it.
async function undoOrder(req, res) {
  const client = await pool.connect();
  try {
    const { rows: [order] } = await client.query(
      'SELECT * FROM material_orders WHERE id = $1 AND job_id = $2',
      [req.params.orderId, req.params.id]
    );
    if (!order) return res.status(404).json({ error: 'That order is not on this job' });
    if (order.status === 'cancelled') {
      return res.status(400).json({ error: 'That order has already been undone' });
    }

    await client.query('BEGIN');
    await client.query(
      `UPDATE material_orders
          SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $1, cancelled_reason = $2
        WHERE id = $3`,
      [req.user?.id || null, String(req.body?.reason || '').trim() || null, order.id]
    );
    const { rowCount: freed } = await client.query(
      `UPDATE job_materials
          SET status = 'needed', updated_at = NOW()
        WHERE job_id = $1 AND status = 'ordered'
          AND id IN (SELECT material_id FROM material_order_lines WHERE order_id = $2)`,
      [req.params.id, order.id]
    );
    await client.query('COMMIT');
    res.json({ ok: true, freed, reference: order.reference });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[materials] undo order failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  } finally { client.release(); }
}

// What an order will say, before it is sent. The same builder as the email, so
// the preview cannot drift from what actually goes out.
async function previewOrder(req, res) {
  const ids = Array.isArray(req.body?.material_ids) ? req.body.material_ids.filter(Boolean) : [];
  try {
    const job = await jobFor(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    const lines = await orderLines(req.params.id, ids);
    const type = await findJobType(job.type);
    const theme = type?.theme_id ? await getThemeById(type.theme_id) : await getDefaultTheme();
    const method = ['collect', 'depot'].includes(req.body?.method) ? req.body.method : 'delivery';
    const order = {
      method,
      required_date: req.body?.required_date || null,
      required_asap: method === 'depot' && req.body?.required_asap === true,
      // The same rules the save follows, so the preview cannot promise the
      // supplier something the email then leaves out — or show the customer's
      // name and street on an order that is deliberately not carrying them.
      // A delivery is the only one that falls back to the job.
      deliver_to: method === 'delivery' ? (req.body?.deliver_to || job.site_address || '')
        : method === 'depot' ? (req.body?.deliver_to || '') : '',
      contact_name: req.body?.contact_name
        || (method === 'delivery' ? job.job_contact || '' : ''),
      contact_phone: req.body?.contact_phone
        || (method === 'delivery' ? job.job_contact_mobile || job.job_contact_phone || '' : ''),
      instructions: req.body?.instructions || '',
      reference: 'MO-preview',
    };
    res.json(orderEmail({ job, order, lines, theme }));
  } catch (err) { console.error('[materials]', err.message); res.status(500).json({ error: 'Server error' }); }
}

module.exports = {
  list, regenerate, addItem, updateItem, removeItem, assignPickup,
  listSuppliers, saveSupplier, removeSupplier, mergeSuppliers,
  unnamedDocuments, nameExistingDocuments,
  createOrder, previewOrder, undoOrder,
};
