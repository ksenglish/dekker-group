// The recycle bin: what admins deleted, and putting it back.
//
// The copies are made by the triggers in migration 154, one group per press
// of a delete button. A group holds the row the button deleted (depth 1) and
// every row the database deleted along with it (a customer's jobs, their
// notes and line items...). Restoring puts every row of the group back as it
// was, ids and all, then links up rows that had only lost their link to it.
const pool = require('../db/pool');

// What to call a table in the report.
const TABLE_LABELS = {
  customers: 'Customer', customer_contacts: 'Customer contact', customer_sites: 'Customer site',
  customer_notes: 'Customer note', jobs: 'Job', line_items: 'Line item', job_notes: 'Job note',
  job_materials: 'Job material', job_costs: 'Job cost', job_files: 'Job file',
  job_attachments: 'Job attachment', job_form_submissions: 'Job form', job_proposals: 'Proposal',
  job_electrical_coc: 'Electrical CoC', quotes: 'Quote', invoices: 'Invoice',
  invoice_payments: 'Invoice payment', schedules: 'Booking', calendar_notes: 'Calendar note',
  timesheets: 'Timesheet entry', todos: 'To-do', leads: 'Lead', products: 'Product',
  suppliers: 'Supplier', subcontractors: 'Subcontractor', users: 'User',
  email_templates: 'Email template', form_templates: 'Form template',
  proposal_templates: 'Proposal template', hub_documents: 'Hub document', hub_folders: 'Hub folder',
  marketing_assets: 'Marketing file', marketing_folders: 'Marketing folder',
  stock_locations: 'Stock location', scanned_documents: 'Scanned document',
  website_jobs: 'Website job', website_media: 'Website image',
};

function tableLabel(table) {
  if (TABLE_LABELS[table]) return TABLE_LABELS[table];
  const words = table.replace(/_/g, ' ').replace(/s$/, '');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const clip = (s, n = 80) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// A few words that say which row it was.
function rowLabel(table, r) {
  const parts = [];
  if (table === 'jobs') {
    if (r.external_ref) parts.push(r.external_ref);
    else if (r.job_number != null) parts.push(`JB${String(r.job_number).padStart(5, '0')}`);
    if (r.title || r.description) parts.push(r.title || r.description);
  } else if (table === 'quotes') {
    if (r.quote_number) parts.push(r.quote_number);
    if (r.title || r.description) parts.push(r.title || r.description);
  } else if (table === 'invoices') {
    if (r.invoice_number) parts.push(r.invoice_number);
  } else if (table === 'timesheets') {
    if (r.date || r.work_date) parts.push(String(r.date || r.work_date).slice(0, 10));
    if (r.hours != null) parts.push(`${r.hours} h`);
  } else if (table === 'schedules') {
    if (r.scheduled_date) parts.push(String(r.scheduled_date).slice(0, 10));
    if (r.notes) parts.push(r.notes);
  } else if (table === 'job_notes' || table === 'customer_notes' || table === 'lead_call_notes') {
    const text = r.note || r.content || r.body || r.text;
    if (text) parts.push(text);
  } else if (table === 'line_items' && r.description) {
    parts.push(r.description);
    if (r.quantity != null) parts.push(`× ${r.quantity}`);
  }
  if (!parts.length) {
    for (const key of ['name', 'title', 'description', 'label', 'filename', 'original_name',
      'file_name', 'company_name', 'email', 'code', 'text', 'note']) {
      if (r[key]) { parts.push(r[key]); break; }
    }
  }
  return clip(parts.join(' · ') || 'Untitled');
}

// The id the button was pressed on, from the request it came from
// ("DELETE /api/customers/<id>"), to tell the main row from others that the
// same press deleted by hand (its line items before the job, say).
function targetId(action) {
  const path = String(action || '').split(' ')[1] || '';
  const segments = path.split('?')[0].split('/').filter(Boolean);
  return segments.reverse().find(s => /^[0-9a-f-]{8,}$/i.test(s) || /^\d+$/.test(s)) || null;
}

async function list({ limit = 200, includeRestored = true } = {}) {
  const { rows: groups } = await pool.query(
    `SELECT g.id, g.deleted_at, g.action, g.restored_at,
            du.name AS deleted_by_name, ru.name AS restored_by_name
       FROM recycle_groups g
       LEFT JOIN users du ON du.id = g.deleted_by
       LEFT JOIN users ru ON ru.id = g.restored_by
      WHERE ($2::boolean OR g.restored_at IS NULL)
      ORDER BY g.deleted_at DESC
      LIMIT $1`, [limit, includeRestored]);
  if (!groups.length) return [];

  const ids = groups.map(g => g.id);
  const [{ rows: roots }, { rows: counts }] = await Promise.all([
    pool.query(
      `SELECT group_id, table_name, row_data FROM recycle_rows
        WHERE group_id = ANY($1::uuid[]) AND depth = 1 ORDER BY id`, [ids]),
    pool.query(
      `SELECT group_id, table_name, COUNT(*)::int AS n FROM recycle_rows
        WHERE group_id = ANY($1::uuid[]) GROUP BY group_id, table_name`, [ids]),
  ]);

  return groups.map(g => {
    const mine = roots.filter(r => r.group_id === g.id);
    const target = targetId(g.action);
    const main = mine.find(r => target && String(r.row_data?.id) === target)
      || mine[mine.length - 1] || null;
    const byTable = counts.filter(c => c.group_id === g.id);
    const total = byTable.reduce((sum, c) => sum + c.n, 0);
    return {
      id: g.id,
      deleted_at: g.deleted_at,
      deleted_by: g.deleted_by_name || null,
      restored_at: g.restored_at,
      restored_by: g.restored_by_name || null,
      kind: main ? tableLabel(main.table_name) : 'Item',
      label: main ? rowLabel(main.table_name, main.row_data) : '',
      total,
      // What else went with it, most first: "3 Line items, 1 Job note".
      also: byTable
        .map(c => ({ kind: tableLabel(c.table_name), n: c.n - (main && c.table_name === main.table_name ? 1 : 0) }))
        .filter(c => c.n > 0)
        .sort((a, b) => b.n - a.n),
    };
  });
}

// Every row of one group, for the report's detail view.
async function detail(groupId) {
  const { rows } = await pool.query(
    `SELECT table_name, depth, row_data FROM recycle_rows WHERE group_id = $1 ORDER BY depth, id`,
    [groupId]);
  return rows.map(r => ({ kind: tableLabel(r.table_name), label: rowLabel(r.table_name, r.row_data), depth: r.depth }));
}

class RestoreError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const COLUMN_CACHE = new Map();
async function insertableColumns(client, table) {
  if (COLUMN_CACHE.has(table)) return COLUMN_CACHE.get(table);
  const { rows } = await client.query(
    `SELECT a.attname
       FROM pg_attribute a
      WHERE a.attrelid = format('public.%I', $1::text)::regclass
        AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      ORDER BY a.attnum`, [table]);
  const cols = rows.map(r => r.attname);
  COLUMN_CACHE.set(table, cols);
  return cols;
}

const ident = name => `"${String(name).replace(/"/g, '""')}"`;

// Puts one group back, all of it or none of it.
async function restore(groupId, user) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [group] } = await client.query(
      'SELECT * FROM recycle_groups WHERE id = $1 FOR UPDATE', [groupId]);
    if (!group) throw new RestoreError('Not in the recycle bin.', 404);
    if (group.restored_at) throw new RestoreError('This has already been put back.', 409);

    const { rows } = await client.query(
      'SELECT id, table_name, row_data FROM recycle_rows WHERE group_id = $1 ORDER BY depth, id',
      [groupId]);

    // A row can need another row of the group back first (a line item its
    // job). Go round until everything is in or a round gets nothing more in.
    let pending = rows;
    let lastErrors = [];
    while (pending.length) {
      const next = [];
      lastErrors = [];
      for (const r of pending) {
        const exists = await client.query(
          `SELECT to_regclass(format('public.%I', $1::text)) AS t`, [r.table_name]);
        if (!exists.rows[0].t) {
          throw new RestoreError(`Can't put this back: the ${tableLabel(r.table_name).toLowerCase()} table no longer exists.`);
        }
        const cols = await insertableColumns(client, r.table_name);
        const list = cols.map(ident).join(', ');
        await client.query('SAVEPOINT recycle_row');
        try {
          await client.query(
            `INSERT INTO ${ident(r.table_name)} (${list}) OVERRIDING SYSTEM VALUE
             SELECT ${list} FROM jsonb_populate_record(NULL::${ident(r.table_name)}, $1::jsonb)`,
            [r.row_data]);
          await client.query('RELEASE SAVEPOINT recycle_row');
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT recycle_row');
          next.push(r);
          lastErrors.push({ r, err });
        }
      }
      if (next.length === pending.length) break;
      pending = next;
    }
    if (lastErrors.length) {
      const { r, err } = lastErrors[0];
      const what = `${tableLabel(r.table_name)} "${rowLabel(r.table_name, r.row_data)}"`;
      const why = err.code === '23505'
        ? 'something with the same details has been added since'
        : err.code === '23503'
          ? 'something it belongs to is no longer there'
          : err.message;
      throw new RestoreError(`Couldn't put it back: ${what}: ${why}. Nothing was changed.`, 409);
    }

    // Rows that were only unlinked when it went: link them up again, unless
    // they've been linked to something else since.
    const { rows: relinks } = await client.query(
      'SELECT * FROM recycle_relinks WHERE group_id = $1 ORDER BY id', [groupId]);
    for (const l of relinks) {
      const exists = await client.query(
        `SELECT to_regclass(format('public.%I', $1::text)) AS t`, [l.table_name]);
      if (!exists.rows[0].t) continue;
      await client.query('SAVEPOINT recycle_link');
      try {
        await client.query(
          `UPDATE ${ident(l.table_name)} SET ${ident(l.column_name)} = CAST($1 AS ${l.column_type})
            WHERE id::text = ANY($2::text[]) AND ${ident(l.column_name)} IS NULL`,
          [l.value, l.row_ids]);
        await client.query('RELEASE SAVEPOINT recycle_link');
      } catch {
        // A link that can't be made again isn't worth losing the rest over.
        await client.query('ROLLBACK TO SAVEPOINT recycle_link');
      }
    }

    await client.query(
      'UPDATE recycle_groups SET restored_at = NOW(), restored_by = $2 WHERE id = $1',
      [groupId, user?.id || null]);
    await client.query('COMMIT');
    return { restored: rows.length };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Puts the triggers on tables added since migration 154. Harmless to run
// every start.
async function install() {
  try {
    const { rows: [r] } = await pool.query('SELECT recycle_install() AS n');
    if (r.n) console.log(`Recycle bin: now covering ${r.n} more table(s)`);
  } catch (err) {
    console.error('Recycle bin: could not check the tables:', err.message);
  }
}

module.exports = { list, detail, restore, install, RestoreError, rowLabel, tableLabel };
