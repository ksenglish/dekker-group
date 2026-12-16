// Spend categories: what a used-up invoice line was actually spent on.
//
// Three jobs, all reading the same tables (migration 150):
//
//   categories     the tree — Consumables, Expenses › Vehicle — for the
//                  placement panel, the report and the assistant to agree on
//   supplier memory  which category a supplier's lines usually go to, so the
//                  second ADR Shop invoice offers Expenses › Vehicle by itself
//   report / search  what was spent, by month, on a category or on anything
//                  whose description mentions tyres
//
// Money is reported excluding GST. A document read as GST-inclusive has its
// lines divided by 1.15, so a tyre bought at a counter and a tyre invoiced to
// the account add up the same way.
const pool = require('../db/pool');

const GST_RATE = 0.15;

const foldSupplier = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

// ── The tree ─────────────────────────────────────────────────────────────────

async function categories({ includeHidden = false } = {}, client = pool) {
  const { rows } = await client.query(
    `SELECT id, name, parent_id, sort_order, is_active
       FROM spend_categories
      ${includeHidden ? '' : 'WHERE is_active'}
      ORDER BY sort_order, LOWER(name)`);
  // Tree order: each top-level category followed by its own children, so a
  // list of paths reads "Expenses, Expenses › Vehicle" rather than mixing.
  const out = [];
  for (const top of rows.filter(r => !r.parent_id)) {
    out.push({ ...top, path: top.name });
    for (const child of rows.filter(r => r.parent_id === top.id)) {
      out.push({ ...child, path: `${top.name} › ${child.name}` });
    }
  }
  return out;
}

// A category and everything under it. Two levels deep, so one pass is enough.
async function withChildren(categoryId, client = pool) {
  const { rows } = await client.query(
    'SELECT id FROM spend_categories WHERE id = $1 OR parent_id = $1', [categoryId]);
  return rows.map(r => r.id);
}

// "vehicle", "Expenses > Vehicle", "expenses › vehicle" — how a person (or the
// assistant) would name one. Matches the full path first, then the bare name.
async function findByName(name, client = pool) {
  const want = String(name || '').toLowerCase().replace(/\s*[>›/]\s*/g, ' › ').trim();
  if (!want) return null;
  const all = await categories({ includeHidden: true }, client);
  return all.find(c => c.path.toLowerCase() === want)
    || all.find(c => c.name.toLowerCase() === want)
    || null;
}

async function addCategory({ name, parentId }, client = pool) {
  const clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (!clean) throw Object.assign(new Error('A category needs a name'), { status: 400 });
  if (clean.length > 80) throw Object.assign(new Error('That name is too long'), { status: 400 });
  if (parentId) {
    const { rows: [parent] } = await client.query(
      'SELECT id, parent_id FROM spend_categories WHERE id = $1', [parentId]);
    if (!parent) throw Object.assign(new Error('That parent category no longer exists'), { status: 404 });
    // Two levels is what was asked for, and what a report can show at a glance.
    if (parent.parent_id) throw Object.assign(new Error('Categories go two levels deep at most'), { status: 400 });
  }
  try {
    const { rows: [row] } = await client.query(
      `INSERT INTO spend_categories (name, parent_id, sort_order)
       VALUES ($1, $2, COALESCE((SELECT MAX(sort_order) + 1 FROM spend_categories
                                  WHERE parent_id IS NOT DISTINCT FROM $2), 1))
       RETURNING *`,
      [clean, parentId || null]);
    return row;
  } catch (err) {
    if (err.code === '23505') throw Object.assign(new Error('There is already a category with that name there'), { status: 409 });
    throw err;
  }
}

async function updateCategory(id, { name, isActive }, client = pool) {
  const sets = [];
  const vals = [];
  if (name !== undefined) {
    const clean = String(name || '').trim().replace(/\s+/g, ' ');
    if (!clean) throw Object.assign(new Error('A category needs a name'), { status: 400 });
    vals.push(clean); sets.push(`name = $${vals.length}`);
  }
  if (isActive !== undefined) { vals.push(!!isActive); sets.push(`is_active = $${vals.length}`); }
  if (!sets.length) throw Object.assign(new Error('Nothing to change'), { status: 400 });
  vals.push(id);
  try {
    const { rows: [row] } = await client.query(
      `UPDATE spend_categories SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
    if (!row) throw Object.assign(new Error('Category not found'), { status: 404 });
    return row;
  } catch (err) {
    if (err.code === '23505') throw Object.assign(new Error('There is already a category with that name there'), { status: 409 });
    throw err;
  }
}

// ── What a supplier usually is ───────────────────────────────────────────────

async function rememberForSupplier(supplier, categoryId, client = pool) {
  const key = foldSupplier(supplier);
  if (!key || !categoryId) return;
  await client.query(
    `INSERT INTO supplier_spend_defaults (supplier_key, supplier, spend_category_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (supplier_key) DO UPDATE SET
       supplier = EXCLUDED.supplier,
       -- The same answer again makes it surer; a different one replaces it,
       -- because the latest decision is the one somebody meant.
       times_used = CASE WHEN supplier_spend_defaults.spend_category_id = EXCLUDED.spend_category_id
                         THEN supplier_spend_defaults.times_used + 1 ELSE 1 END,
       spend_category_id = EXCLUDED.spend_category_id,
       updated_at = NOW()`,
    [key, String(supplier).trim(), categoryId]);
}

async function defaultForSupplier(supplier, client = pool) {
  const key = foldSupplier(supplier);
  if (!key) return null;
  const { rows: [row] } = await client.query(
    `SELECT d.spend_category_id AS id, d.times_used, c.name, c.is_active, p.name AS parent_name
       FROM supplier_spend_defaults d
       JOIN spend_categories c ON c.id = d.spend_category_id
       LEFT JOIN spend_categories p ON p.id = c.parent_id
      WHERE d.supplier_key = $1`, [key]);
  if (!row || !row.is_active) return null;
  return {
    id: row.id,
    path: row.parent_name ? `${row.parent_name} › ${row.name}` : row.name,
    times_used: row.times_used,
  };
}

// ── Dates ────────────────────────────────────────────────────────────────────

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function range(from, to) {
  if (!ISO_DATE.test(String(from || '')) || !ISO_DATE.test(String(to || ''))) {
    throw Object.assign(new Error('Pick a start and end date'), { status: 400 });
  }
  if (from > to) throw Object.assign(new Error('The start date is after the end date'), { status: 400 });
  return { from, to };
}

// Every month from the first to the last, so a month with nothing spent shows
// as a zero rather than as a gap nobody notices.
function monthsBetween(from, to) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ey, em] = to.split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

const round2 = n => Math.round(Number(n || 0) * 100) / 100;

// The amount of one line, ex GST, as SQL. Expects the scan as `s` and the
// quantity and unit price as the two expressions given.
const EX_GST = (qty, price) =>
  `(${qty} * ${price} / CASE WHEN s.gst_treatment = 'inclusive' THEN ${1 + GST_RATE} ELSE 1 END)`;

// The date a document counts on: the date printed on it, or the day it
// arrived when the scan could not read one.
const DOC_DATE = 'COALESCE(s.invoice_date, s.created_at::date)';

// ── The report ───────────────────────────────────────────────────────────────

// Spend on used-up lines in a category (and its children), month by month.
// With no category, everything used-up, broken down by category — the lines
// nobody categorised included, so the total is the whole of it.
async function report({ categoryId = null, from, to }, client = pool) {
  ({ from, to } = range(from, to));
  const ids = categoryId ? await withChildren(categoryId, client) : null;
  if (categoryId && !ids.length) throw Object.assign(new Error('Category not found'), { status: 404 });

  const { rows } = await client.query(
    `SELECT to_char(${DOC_DATE}, 'YYYY-MM') AS month,
            p.spend_category_id,
            s.supplier,
            ${EX_GST('p.quantity', 'COALESCE(p.unit_price, 0)')} AS amount
       FROM scan_line_placements p
       JOIN job_cost_scans s ON s.id = p.scan_id
      WHERE p.destination = 'not_stock'
        AND ${DOC_DATE} BETWEEN $1::date AND $2::date
        AND ($3::uuid[] IS NULL OR p.spend_category_id = ANY($3::uuid[]))`,
    [from, to, ids]);

  const cats = await categories({ includeHidden: true }, client);
  const byId = new Map(cats.map(c => [c.id, c]));
  // Lines in a sub-category roll up to the top level when no category was
  // picked, and show by sub-category when one was.
  const groupOf = id => {
    if (!id) return { key: 'none', label: 'Used up (no category)' };
    const c = byId.get(id);
    if (!c) return { key: 'none', label: 'Used up (no category)' };
    if (!categoryId && c.parent_id) return { key: c.parent_id, label: byId.get(c.parent_id)?.name || c.name };
    return { key: c.id, label: categoryId ? c.path : c.name };
  };

  const months = new Map(monthsBetween(from, to).map(m => [m, 0]));
  const groups = new Map();
  const suppliers = new Map();
  let total = 0;
  for (const r of rows) {
    const amount = Number(r.amount) || 0;
    total += amount;
    months.set(r.month, (months.get(r.month) || 0) + amount);
    const g = groupOf(r.spend_category_id);
    const entry = groups.get(g.key) || { id: g.key === 'none' ? null : g.key, label: g.label, total: 0 };
    entry.total += amount;
    groups.set(g.key, entry);
    const sup = (r.supplier || 'Supplier not read').trim();
    suppliers.set(sup, (suppliers.get(sup) || 0) + amount);
  }

  return {
    category: categoryId ? { id: categoryId, path: byId.get(categoryId)?.path || null } : null,
    from, to,
    gst: 'excluded',
    total: round2(total),
    line_count: rows.length,
    by_month: [...months].map(([month, amount]) => ({ month, total: round2(amount) })),
    by_category: [...groups.values()].map(g => ({ ...g, total: round2(g.total) }))
      .sort((a, b) => b.total - a.total),
    by_supplier: [...suppliers].map(([supplier, amount]) => ({ supplier, total: round2(amount) }))
      .sort((a, b) => b.total - a.total).slice(0, 15),
  };
}

// ── Searching the lines themselves ───────────────────────────────────────────

// Finer than any category: "tyres this year", "coffees this year", "what did
// we spend at ADR". Any question, answered from the lines themselves.
// Reads every line on every invoice and credit note, placed or not, so a tyre
// that went onto a job is found as well as one filed under Vehicle.
// Statements and remittances are left out — they repeat invoices already here.
const NUM = expr => `CASE WHEN (${expr}) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${expr})::numeric END`;

async function searchLines({
  terms = [], categoryId = null, supplier = null, from, to, limit = 40,
}, client = pool) {
  ({ from, to } = range(from, to));
  const words = (Array.isArray(terms) ? terms : [terms])
    .map(t => String(t || '').trim()).filter(t => t.length >= 2).slice(0, 10);
  const ids = categoryId ? await withChildren(categoryId, client) : null;

  const { rows } = await client.query(
    `WITH lines AS (
       SELECT s.id AS scan_id, s.supplier, s.invoice_number, s.gst_treatment,
              ${DOC_DATE} AS doc_date,
              (li.ord - 1)::int AS line_index,
              li.item ->> 'description' AS description,
              COALESCE(${NUM("li.item ->> 'quantity'")}, 1) AS quantity,
              COALESCE(${NUM("li.item ->> 'unit_price'")}, 0) AS unit_price,
              p.destination, p.spend_category_id, j.job_number
         FROM job_cost_scans s
         CROSS JOIN LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(s.parsed_items) = 'array' THEN s.parsed_items ELSE '[]'::jsonb END
         ) WITH ORDINALITY AS li(item, ord)
         LEFT JOIN scan_line_placements p ON p.scan_id = s.id AND p.line_index = li.ord - 1
         LEFT JOIN jobs j ON j.id = COALESCE(p.job_id, s.job_id)
        WHERE COALESCE(s.document_type, 'invoice') IN ('invoice', 'credit_note')
          AND ${DOC_DATE} BETWEEN $1::date AND $2::date
     )
     SELECT s.*, to_char(s.doc_date, 'YYYY-MM-DD') AS day,
            ${EX_GST('s.quantity', 's.unit_price')} AS amount
       FROM lines s
      WHERE (cardinality($3::text[]) = 0
             OR s.description ILIKE ANY (SELECT '%' || w || '%' FROM unnest($3::text[]) w))
        AND ($4::uuid[] IS NULL OR s.spend_category_id = ANY($4::uuid[]))
        AND ($5::text IS NULL OR s.supplier ILIKE '%' || $5 || '%')
      ORDER BY s.doc_date DESC, s.line_index`,
    [from, to, words, ids, supplier ? String(supplier).trim() : null]);

  const cats = await categories({ includeHidden: true }, client);
  const byId = new Map(cats.map(c => [c.id, c]));
  const months = new Map();
  let total = 0;
  for (const r of rows) {
    const amount = Number(r.amount) || 0;
    total += amount;
    const m = r.day.slice(0, 7);
    months.set(m, (months.get(m) || 0) + amount);
  }

  const filedAs = r => {
    if (r.destination === 'not_stock') return r.spend_category_id ? (byId.get(r.spend_category_id)?.path || 'Used up') : 'Used up';
    if (r.destination === 'job' || r.job_number) return r.job_number ? `Job JB${String(r.job_number).padStart(5, '0')}` : 'A job';
    if (r.destination === 'location') return 'Stock';
    return 'Not placed yet';
  };

  return {
    from, to, gst: 'excluded',
    match_count: rows.length,
    total: round2(total),
    by_month: [...months].sort().map(([month, amount]) => ({ month, total: round2(amount) })),
    lines: rows.slice(0, Math.min(Number(limit) || 40, 100)).map(r => ({
      date: r.day,
      supplier: r.supplier,
      invoice_number: r.invoice_number,
      description: r.description,
      quantity: Number(r.quantity),
      amount_ex_gst: round2(r.amount),
      filed_as: filedAs(r),
    })),
    lines_truncated: rows.length > Math.min(Number(limit) || 40, 100),
  };
}

module.exports = {
  categories, findByName, addCategory, updateCategory,
  rememberForSupplier, defaultForSupplier,
  report, searchLines, monthsBetween, foldSupplier,
};
