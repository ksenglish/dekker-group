// Turning an accepted quote into a list of things to order.
//
// A quote is written for the customer. "Supply & install bathroom extractor"
// is one line and one price, and the person ordering needs the fan, the duct,
// the grille and the fixings, each against the supplier who sells it. So an
// accepted quote is exploded:
//
//   a kit          → its parts, multiplied through
//   a proposal     → the products the price was built from
//   anything else  → itself, if it is a product at all
//
// Labour lines, adjustments and anything typed straight onto a quote with no
// product behind it are left out: nobody orders those.
//
// Regenerating replaces only what a quote produced. Anything added by hand
// stays, because somebody put it there on purpose.
const pool = require('../db/pool');

const num = v => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : 0);
const round3 = n => Math.round(n * 1000) / 1000;

// The products a proposal was priced from, exploded — a kit inside one is
// parts all the way down, the same as a kit on the quote itself.
async function proposalProducts(proposalId, client) {
  const { rows } = await client.query(
    `SELECT pp.description, pp.quantity, pp.product_id,
            p.supplier, p.unit, p.name AS product_true_name,
            (SELECT COUNT(*)::int FROM product_components pc WHERE pc.parent_id = p.id) AS kit_parts
       FROM job_proposal_products pp
       LEFT JOIN products p ON p.id = pp.product_id
      WHERE pp.proposal_id = $1
      ORDER BY pp.sort_order, pp.id`,
    [proposalId]
  );
  const out = [];
  for (const pp of rows) {
    const qty = num(pp.quantity);
    if (qty <= 0) continue;
    if (pp.product_id && pp.kit_parts > 0) {
      out.push(...await kitParts(pp.product_id, qty, 'proposal_product', client));
    } else {
      out.push({
        product_id: pp.product_id || null,
        description: pp.description || pp.product_true_name || 'Material',
        supplier: pp.supplier || null,
        unit: pp.unit || null,
        quantity: qty,
        source: 'proposal_product',
      });
    }
  }
  return out;
}

// Which proposals this quote was built from.
//
// Asked of the proposal rather than of the quote's lines. A proposal records
// the quote it was quoted onto, and that survives things the line items do
// not: editing the quote deletes and rewrites every line, and a proposal is
// one summary line anyway when "Itemise on the quote" is left off — so the
// materials cannot depend on a tag riding along on a line that may not exist
// and may not have survived.
//
// The line tag is still read, for quotes raised before proposals recorded it.
async function proposalsFor(quoteId, client) {
  const { rows } = await client.query(
    `SELECT id FROM job_proposals WHERE quoted_on = $1
      UNION
     SELECT DISTINCT proposal_id FROM line_items
      WHERE quote_id = $1 AND proposal_id IS NOT NULL`,
    [quoteId]
  );
  return rows.map(r => r.id).filter(Boolean);
}

// One quote's worth of orderable material, already exploded and merged.
async function explodeQuote(quoteId, client = pool) {
  const { rows: lines } = await client.query(
    `SELECT li.id, li.description, li.quantity, li.product_id, li.product_name, li.proposal_id,
            p.name AS product_true_name, p.supplier, p.unit,
            (SELECT COUNT(*)::int FROM product_components pc WHERE pc.parent_id = p.id) AS kit_parts
       FROM line_items li
       LEFT JOIN products p ON p.id = li.product_id
      WHERE li.quote_id = $1
      ORDER BY li.created_at`,
    [quoteId]
  );

  const out = [];

  // The proposals first, whatever the quote's lines happen to look like. A
  // proposal that was quoted stands for its whole scope, and the materials are
  // the products that scope was priced from — one set per proposal, whether it
  // reached the quote as a single summary line or as one line per product.
  //
  // Every product a proposal accounts for is remembered, including the kits it
  // is made of, so the lines below cannot add the same thing a second time.
  const covered = new Set();
  for (const proposalId of await proposalsFor(quoteId, client)) {
    const { rows: own } = await client.query(
      'SELECT product_id FROM job_proposal_products WHERE proposal_id = $1 AND product_id IS NOT NULL',
      [proposalId]
    );
    own.forEach(r => covered.add(r.product_id));
    for (const item of await proposalProducts(proposalId, client)) {
      if (item.product_id) covered.add(item.product_id);
      out.push(item);
    }
  }

  for (const line of lines) {
    const qty = num(line.quantity);
    if (qty <= 0) continue;

    // Its proposal has been taken care of above, however the line is tagged.
    if (line.proposal_id) continue;

    // No product behind it: labour, an adjustment, something typed in. Nothing
    // to order.
    if (!line.product_id) continue;

    // An itemised proposal puts its products on the quote as ordinary lines,
    // and editing a quote strips the tag that said where they came from. The
    // proposal has already accounted for these, and merge() adds quantities
    // together — so counting them here would order twice as much timber.
    if (covered.has(line.product_id)) continue;

    if (line.kit_parts > 0) {
      out.push(...await kitParts(line.product_id, qty, 'kit_component', client));
      continue;
    }

    out.push({
      product_id: line.product_id,
      description: line.product_true_name || line.product_name || line.description,
      supplier: line.supplier || null,
      unit: line.unit || null,
      quantity: qty,
      source: 'quote_line',
    });
  }

  return merge(out);
}

// A kit's parts, multiplied by how many kits were quoted.
async function kitParts(kitId, kitQty, source, client) {
  const { rows } = await client.query(
    `SELECT pc.quantity, pc.component_id, p.name, p.supplier, p.unit,
            (SELECT COUNT(*)::int FROM product_components inner_pc
              WHERE inner_pc.parent_id = p.id) AS kit_parts
       FROM product_components pc
       JOIN products p ON p.id = pc.component_id
      WHERE pc.parent_id = $1
      ORDER BY pc.sort_order, p.name`,
    [kitId]
  );
  const out = [];
  for (const part of rows) {
    const qty = round3(num(part.quantity) * kitQty);
    if (qty <= 0) continue;
    // A kit made of kits: keep going down until there are only real products.
    if (part.kit_parts > 0) {
      out.push(...await kitParts(part.component_id, qty, source, client));
      continue;
    }
    out.push({
      product_id: part.component_id,
      description: part.name,
      supplier: part.supplier || null,
      unit: part.unit || null,
      quantity: qty,
      source,
    });
  }
  return out;
}

// The same product twice is one line of twice as many — a person ordering
// wants one number per thing, not a row per place it was quoted.
function merge(items) {
  const byKey = new Map();
  for (const item of items) {
    const key = item.product_id || `desc:${item.description.toLowerCase()}`;
    const found = byKey.get(key);
    if (found) {
      found.quantity = round3(found.quantity + item.quantity);
      // A merged line that came from two different places is simply "from the
      // quote" — the distinction only matters for deciding what to replace.
      if (found.source !== item.source) found.source = 'quote_line';
    } else {
      byKey.set(key, { ...item, quantity: round3(item.quantity) });
    }
  }
  return [...byKey.values()];
}

/**
 * What of a list can come off our own shelf, and what still has to be bought.
 *
 * A line for eight when seven are in the warehouse is really two lines: seven
 * to collect and one to order. Split here, as the line lands, rather than
 * drawn that way on the screen — because the screen is not the only thing
 * that reads a line. An order is sent from one, and a line that still said
 * eight would order eight however it had been grouped.
 *
 * Warehouse before van, and vans in name order after it. Stock on a van is
 * already out with somebody; taking from the shelf first is what avoids a
 * van-to-van trip to supply a job neither van is on.
 *
 * What this job has already claimed is taken off first, so a material added
 * by hand cannot be given the same seven latches the quote's line was given
 * an hour ago.
 *
 * It is not a reservation. Nothing is set aside and no stock moves — that
 * happens when the material is actually used. Two jobs that each want the
 * same seven are each told they can have them, exactly as they are today when
 * the list says nothing at all.
 */
async function splitAgainstStock(client, jobId, items) {
  const productIds = [...new Set(items.map(i => i.product_id).filter(Boolean))];
  if (!productIds.length) return items.map(i => ({ ...i, stock_source: null, stock_location_id: null }));

  const { rows: held } = await client.query(
    `SELECT sl.product_id, sl.location_id, sl.quantity, loc.type, loc.name
       FROM stock_levels sl
       JOIN stock_locations loc ON loc.id = sl.location_id
      WHERE sl.product_id = ANY($1::uuid[]) AND loc.is_active AND sl.quantity > 0
      ORDER BY CASE loc.type WHEN 'warehouse' THEN 0 ELSE 1 END, loc.name`,
    [productIds]
  );
  const { rows: claimed } = await client.query(
    `SELECT product_id, SUM(quantity) AS taken
       FROM job_materials
      WHERE job_id = $1 AND product_id = ANY($2::uuid[])
        AND stock_source IS NOT NULL AND status <> 'cancelled'
      GROUP BY product_id`,
    [jobId, productIds]
  );

  // What is left of each location's shelf once this job's existing lines have
  // had theirs. Spent down as the list is walked, so two lines for the same
  // product in one quote cannot both be given the last one.
  const shelf = new Map();
  for (const h of held) {
    if (!shelf.has(h.product_id)) shelf.set(h.product_id, []);
    shelf.get(h.product_id).push({
      locationId: h.location_id, kind: h.type, name: h.name, left: num(h.quantity),
    });
  }
  for (const c of claimed) {
    let owed = num(c.taken);
    for (const slot of shelf.get(c.product_id) || []) {
      const off = Math.min(owed, slot.left);
      slot.left -= off;
      owed -= off;
      if (owed <= 0) break;
    }
  }

  const round = v => Math.round(v * 1000) / 1000;
  const out = [];
  for (const item of items) {
    let want = num(item.quantity);
    const slots = item.product_id ? (shelf.get(item.product_id) || []) : [];
    for (const slot of slots) {
      if (want <= 0) break;
      const take = round(Math.min(want, slot.left));
      if (take <= 0) continue;
      slot.left = round(slot.left - take);
      want = round(want - take);
      out.push({
        ...item, quantity: take,
        stock_source: slot.kind, stock_location_id: slot.locationId,
      });
    }
    // Whatever the shelf could not cover still has to be bought. A line fully
    // covered produces no supplier row at all rather than one for nothing.
    if (want > 0) {
      out.push({ ...item, quantity: want, stock_source: null, stock_location_id: null });
    }
  }
  return out;
}

// Writes the exploded list onto the job, replacing whatever that quote put
// there last time and leaving everything else alone.
//
// A material already ordered is kept as it is: it has been sent to a supplier,
// and quietly changing or removing it would make the order and the job
// disagree about what is coming.
async function syncFromQuote(quoteId, jobId) {
  if (!jobId || !quoteId) return { added: 0, kept: 0, removed: 0 };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const items = await explodeQuote(quoteId, client);

    const { rowCount: removed } = await client.query(
      `DELETE FROM job_materials
        WHERE job_id = $1 AND source_quote_id = $2 AND status = 'needed'`,
      [jobId, quoteId]
    );

    // What survived — ordered or received — is not added a second time.
    const { rows: kept } = await client.query(
      'SELECT product_id, description FROM job_materials WHERE job_id = $1 AND source_quote_id = $2',
      [jobId, quoteId]
    );
    const keptKeys = new Set(kept.map(k => k.product_id || `desc:${k.description.toLowerCase()}`));

    // Split only what is actually going to be written. Asking the shelf about
    // a line that is being skipped would spend stock on a row that never
    // lands, and the next line along would be told there was less than there
    // is.
    const wanted = items.filter(
      item => !keptKeys.has(item.product_id || `desc:${item.description.toLowerCase()}`));
    const rows = await splitAgainstStock(client, jobId, wanted);

    let added = 0;
    for (const [i, item] of rows.entries()) {
      await client.query(
        `INSERT INTO job_materials
           (job_id, product_id, description, supplier, unit, quantity, source, source_quote_id, sort_order,
            stock_source, stock_location_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [jobId, item.product_id, item.description, item.supplier, item.unit,
         item.quantity, item.source, quoteId, i, item.stock_source, item.stock_location_id]
      );
      added++;
    }

    await client.query('COMMIT');
    return { added, kept: kept.length, removed };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { client.release(); }
}

// The job's list, grouped the way it is ordered: by supplier.
// A date as a crew reads it off a phone: 30/11/26.
//
// The DATE comes back from pg as a Date at UTC midnight, so it is read with
// the UTC getters — any other way it is the day before, somewhere else.
function shortDate(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${String(d.getUTCFullYear()).slice(2)}`;
}

/**
 * What has been arranged for one line, in the words a crew needs.
 *
 * One sentence per line saying what is happening to it and when — which is
 * the only question anybody standing on site has about the materials list.
 * "To order" answered none of it.
 *
 * Built here rather than on the screen because the same answer has to come
 * out the same everywhere it is read.
 */
function arrangementFor({ pickupName, order }) {
  if (pickupName) {
    return { kind: 'pickup', text: `${pickupName} to organise pick up` };
  }
  if (!order) return null;
  // "as soon as they can" rather than a date, where that is what was asked for.
  // It reads as the end of the same sentence the dates read as, so the line
  // still answers "and when" without a second shape of answer.
  const when = order.required_asap ? 'as soon as they can' : shortDate(order.required_date);
  const on = order.required_asap ? '' : 'on ';
  const forWhen = order.required_asap ? '' : 'for ';
  if (order.method === 'collect') {
    const who = order.contact_name ? ` for ${order.contact_name}` : '';
    return {
      kind: 'collect',
      text: `Click and Collect ordered${who} to pick up${when ? ` ${on}${when}` : ''}`,
    };
  }
  if (order.method === 'depot') {
    return { kind: 'depot', text: `Ordered in to the depot${when ? ` ${forWhen}${when}` : ''}` };
  }
  return { kind: 'delivery', text: `Delivery organised${when ? ` ${forWhen}${when}` : ''}` };
}

async function listForJob(jobId) {
  const { rows } = await pool.query(
    `SELECT m.*, s.email AS supplier_email, s.account_ref AS supplier_account,
            s.order_emails AS supplier_order_emails, p.sku,
            -- How many of this we already hold. The question a materials list
            -- is really asking is how many to buy, and that is what is needed
            -- less what is already in the warehouse or on a van. Without it
            -- the list says "8 needed" and somebody orders eight with three
            -- of them sitting on the shelf.
            --
            -- On hand, not available: nothing here is set aside, so two jobs
            -- needing the same three all see the same three.
            COALESCE(sl.on_hand, 0) AS stock_on_hand,
            -- Whose van, so "Van Stock · 1 each" is an instruction rather
            -- than a riddle.
            loc.name AS stock_location_name,
            pu.name AS pickup_name,
            ord.method AS order_method, ord.required_date AS order_date,
            ord.required_asap AS order_asap,
            ord.contact_name AS order_contact
       FROM job_materials m
       LEFT JOIN suppliers s ON LOWER(s.name) = LOWER(m.supplier)
       LEFT JOIN products p ON p.id = m.product_id
       LEFT JOIN (
         SELECT product_id, SUM(quantity) AS on_hand
           FROM stock_levels GROUP BY product_id
       ) sl ON sl.product_id = m.product_id
       LEFT JOIN stock_locations loc ON loc.id = m.stock_location_id
       LEFT JOIN users pu ON pu.id = m.pickup_user_id
       -- The order this line is actually on, latest first, ignoring any that
       -- have been undone — an undone order is one the line is free of.
       LEFT JOIN LATERAL (
         SELECT o.method, o.required_date, o.required_asap, o.contact_name
           FROM material_order_lines l
           JOIN material_orders o ON o.id = l.order_id
          WHERE l.material_id = m.id AND o.status <> 'cancelled'
          ORDER BY o.created_at DESC
          LIMIT 1
       ) ord ON TRUE
      WHERE m.job_id = $1
      ORDER BY CASE m.stock_source WHEN 'warehouse' THEN 0 WHEN 'van' THEN 1 ELSE 2 END,
               COALESCE(m.supplier, 'zzz'), m.sort_order, m.created_at`,
    [jobId]
  );

  // Which products this job is already taking off the shelf. A supplier line
  // for the rest of one of them must not also be told there are seven in
  // stock: those seven are the line above it, and saying so twice is how one
  // shelf gets counted as two.
  const takenFromStock = new Set(
    rows.filter(m => m.stock_source && m.product_id).map(m => m.product_id));

  const groups = new Map();
  for (const m of rows) {
    // Our own shelf is not a supplier, and the only thing to arrange for it is
    // somebody to go and get it. Grouping by the kind rather than by the
    // location keeps it to the two headings a list is read for; which van is
    // said on the line.
    const key = m.stock_source ? `stock:${m.stock_source}` : m.supplier || '';
    if (!groups.has(key)) {
      groups.set(key, {
        stock_source: m.stock_source || null,
        supplier: m.stock_source ? null : m.supplier || null,
        supplier_email: m.supplier_email || null,
        supplier_account: m.supplier_account || null,
        // The other addresses an order to them must also reach, so the order
        // screen can say where it is going before it goes.
        supplier_order_emails: m.supplier_order_emails || [],
        items: [],
      });
    }
    groups.get(key).items.push({
      ...m,
      quantity: num(m.quantity),
      stock_on_hand: num(m.stock_on_hand),
      stock_already_taken: !m.stock_source && !!m.product_id && takenFromStock.has(m.product_id),
      arrangement: arrangementFor({
        pickupName: m.pickup_name,
        order: m.order_method
          ? { method: m.order_method, required_date: m.order_date,
              required_asap: m.order_asap, contact_name: m.order_contact }
          : null,
      }),
    });
  }
  return [...groups.values()];
}

module.exports = {
  explodeQuote, syncFromQuote, listForJob, merge, arrangementFor, shortDate,
  splitAgainstStock,
};
