// What a priced line costs us.
//
// One definition, used by the quote that shows a margin and by the forecast
// that adds those margins up. Two definitions would be two answers to the same
// question, and the one on the report would be the one nobody could reconcile.
//
// A line linked to something on the Price List costs what that thing costs,
// read live, so the figure on screen is today's. A line typed in by hand —
// labour, an allowance, "supply and install as discussed" — has nothing on the
// Price List to read, and carries a cost an admin typed against it.
//
// The Price List wins where there is one, because it is the one that keeps
// itself up to date — unless an admin has looked at this line and said
// otherwise. A supplier quotes this job a price that is not the list price; a
// product is on the list at trade and this one came off the shelf. Then the
// list is honestly reporting a cost that is not the cost of this line, and the
// person who knows that gets the last word. That is what the override is, and
// it is recorded on the line rather than guessed at.
//
// Where there is neither, nothing is invented: a margin worked out as though
// the unknown part were all profit is worse than no margin at all, so what is
// unknown is counted and said out loud instead.
const pool = require('../db/pool');

// Where a line's cost came from, so a screen can say. A figure read off the
// Price List, a figure somebody typed in August and a figure somebody typed
// over the list are all costs, but only one of them is still looking after
// itself.
const FROM_LIST = 'price_list';
const TYPED = 'typed';
const OVERRIDE = 'override';

// The cost of each line of a quote or a job, as a map of line id to
// { cents, source, listCents }. Lines with neither a Price List cost nor a
// typed one are absent rather than zero, because zero is a cost and "we do not
// know" is not.
//
// listCents is what the Price List says per unit, where it says anything, and
// travels alongside even when it lost — so the screen can show what was
// overridden and offer it back, instead of the old figure vanishing the moment
// somebody types over it.
async function costOfLines(lineIds) {
  const ids = (lineIds || []).filter(Boolean);
  if (!ids.length) return new Map();
  const { rows } = await pool.query(
    `SELECT li.id, li.quantity, li.unit_price, li.unit_cost_cents, li.unit_cost_overridden, p.cost_price, p.cost_pct_of_sell
       FROM line_items li
       LEFT JOIN products p ON p.id = li.product_id
      WHERE li.id = ANY($1::uuid[])`,
    [ids]
  );
  const out = new Map();
  for (const r of rows) {
    const qty = Number(r.quantity) || 0;
    // A product costed as a % of its sell price (Kyle, 26/12/2026: lawn mowing
    // at $40 or $60) costs that % of what this line charges, so changing the
    // price on the job moves the cost with it.
    const pct = r.cost_pct_of_sell != null ? Number(r.cost_pct_of_sell) : null;
    const listCents = pct > 0 ? Math.round((Number(r.unit_price) || 0) * pct / 100)
      : r.cost_price > 0 ? r.cost_price : null;
    // Somebody looked at this line and said what it costs. That beats the list,
    // which is a true statement about the product and not about this line.
    //
    // It is only called an override where there was a list price to override.
    // The same typing on a labour line is not a disagreement with anything —
    // it is the only answer there has ever been — and calling it one would put
    // every hand-costed line on a quote into a count that is meant to say
    // "these figures were argued with".
    if (r.unit_cost_overridden && r.unit_cost_cents != null) {
      out.set(r.id, {
        cents: Math.round(qty * r.unit_cost_cents),
        source: listCents != null ? OVERRIDE : TYPED,
        listCents,
      });
    // A product on the list with no cost against it is as unknown as no
    // product at all — the row exists, the number was never filled in. So the
    // typed figure gets its turn in that case too.
    } else if (listCents != null) {
      out.set(r.id, { cents: Math.round(qty * listCents), source: FROM_LIST, listCents });
    } else if (r.unit_cost_cents != null) {
      out.set(r.id, { cents: Math.round(qty * r.unit_cost_cents), source: TYPED, listCents: null });
    }
  }
  return out;
}

// The cents alone, for the callers that only want the money.
const centsOf = entry => (entry == null ? null : entry.cents);

/**
 * Line rows with the cost taken off them, for anybody who may not see it.
 *
 * `SELECT *` on line_items carries unit_cost_cents, and these rows are handed
 * to the job page, the quote page and — on a public quote — to the customer
 * themselves. The cost column has always been admin-only on screen, but the
 * figure was in the response behind it either way, which is not the same thing
 * as hidden. Deleted rather than nulled: a nil cost is a cost, and something
 * downstream would add it up.
 */
const COST_FIELDS = ['unit_cost_cents', 'unit_cost_overridden'];
const withoutCost = rows => (rows || []).map(row => {
  const out = { ...row };
  for (const f of COST_FIELDS) delete out[f];
  return out;
});

/** Cost against a set of line items, with what is missing counted. */
function summarise(items, costs) {
  let cost = 0;
  let costed = 0;
  let typed = 0;
  let overridden = 0;
  let uncosted = 0;
  let uncostedSell = 0;
  for (const i of items) {
    const found = costs.get(i.id);
    if (found) {
      cost += found.cents;
      costed++;
      // An override is a typed figure too — it is a number somebody wrote down
      // once, not one that follows a supplier's price. It is counted again on
      // its own below because it is worth knowing which lines disagree with
      // the Price List on purpose.
      if (found.source === TYPED || found.source === OVERRIDE) typed++;
      if (found.source === OVERRIDE) overridden++;
    } else {
      uncosted++;
      uncostedSell += Math.round(Number(i.quantity) * i.unit_price);
    }
  }
  return {
    cost_cents: cost,
    costed_lines: costed,
    // How many of those costs are somebody's typing rather than the Price
    // List's. Both are costs; only one of them keeps itself current, and a
    // margin built mostly on the other is worth knowing about.
    typed_lines: typed,
    // How many of them were typed over a Price List cost rather than in place
    // of a missing one. Deliberate, and worth saying so: a quote whose margin
    // rests on six hand-corrected costs is a different thing from one that
    // reads straight off the list.
    overridden_lines: overridden,
    uncosted_lines: uncosted,
    // What the uncosted lines sell for, which is how much of the margin below
    // is guesswork. A quote that is half labour says so in one number.
    uncosted_sell_cents: uncostedSell,
  };
}

/**
 * Resolve each line's cost onto the row, and summarise the lot.
 *
 * The rows are mutated, which is what every caller wants: they are rows on
 * their way out of a handler, and the screen reads cost_cents off them.
 *
 * Both halves together, deliberately. A handler that sent the lines and not
 * the summary left the margin block answering with whatever was true when the
 * page was opened — a line reading 50% above a block reading 100%, which is
 * two answers to one question on one screen with the wrong one in the larger
 * type.
 */
async function costedSummary(rows) {
  const costs = await costOfLines(rows.map(i => i.id));
  rows.forEach(i => {
    const found = costs.get(i.id);
    if (found) {
      i.cost_cents = found.cents;
      i.cost_source = found.source;
      // What the Price List says, even where it lost, so the screen can show
      // what was overridden and hand it back.
      i.list_cost_cents = found.listCents;
    }
  });
  return summarise(rows, costs);
}

/**
 * Cost per job, for the jobs given.
 *
 * The job's own line items — the ones that get invoiced — not any quote's
 * copy of them, which is the same rule the job's revenue follows.
 */
async function costOfJobs(jobIds) {
  const ids = (jobIds || []).filter(Boolean);
  if (!ids.length) return new Map();
  // The same rule as a single line: an admin's own figure where there is one,
  // the Price List next, the typed figure where there is no list price, and
  // nothing counted where there is none of the three. Written as one
  // expression so the report and the quote cannot drift into two answers.
  const { rows } = await pool.query(
    `WITH priced AS (
       SELECT li.job_id,
              li.quantity * li.unit_price AS revenue_cents,
              CASE WHEN li.unit_cost_overridden AND li.unit_cost_cents IS NOT NULL
                     THEN li.quantity * li.unit_cost_cents
                   WHEN p.cost_pct_of_sell > 0 THEN li.quantity * ROUND(li.unit_price * p.cost_pct_of_sell / 100)
                   WHEN p.cost_price > 0 THEN li.quantity * p.cost_price
                   WHEN li.unit_cost_cents IS NOT NULL THEN li.quantity * li.unit_cost_cents
              END AS cost_cents
         FROM line_items li
         LEFT JOIN products p ON p.id = li.product_id
        WHERE li.job_id = ANY($1::uuid[]) AND li.quote_id IS NULL
     )
     SELECT job_id,
            COUNT(*)::int AS line_count,
            COUNT(cost_cents)::int AS costed_lines,
            COALESCE(SUM(revenue_cents), 0)::bigint AS revenue_cents,
            COALESCE(SUM(cost_cents), 0)::bigint AS cost_cents
       FROM priced
      GROUP BY job_id`,
    [ids]
  );
  const out = new Map();
  for (const r of rows) {
    out.set(r.job_id, {
      revenue_cents: Number(r.revenue_cents),
      cost_cents: Number(r.cost_cents),
      line_count: r.line_count,
      costed_lines: r.costed_lines,
    });
  }
  return out;
}

module.exports = {
  costOfLines, summarise, costedSummary, costOfJobs, centsOf, withoutCost,
  FROM_LIST, TYPED, OVERRIDE,
};
