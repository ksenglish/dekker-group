import styles from '../../pages/products/Products.module.css';

// What we already hold of a product, said in the two places it changes a
// decision: the price list, where it answers "do we even need to buy this",
// and a job's materials list, where it answers "how many".
//
// One component because the two have to agree. A price list reading "3 in
// stock" beside a materials list that quietly wants eight more is two
// screens disagreeing about the same shelf.

// Quantities are NUMERIC(12,2) — 2.5 metres of duct is a real figure — so a
// whole number is written whole and the rest keeps only what it needs.
const amount = v => {
  const n = parseFloat(v) || 0;
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
};

/**
 * `quantity` — what is on hand across the warehouse and every van.
 * `needed`   — what this job wants, where there is such a thing. Given one,
 *              the badge says what is left to buy rather than only what is
 *              held, which is the question the materials list is asking.
 * `unit`     — written only where it is not the bare "each" that adds nothing.
 *
 * On hand, not available: nothing is set aside here, so two jobs that each
 * want the same three are each told there are three. Saying so is still far
 * better than the list saying nothing and somebody ordering a full eight with
 * three on the shelf — but it is not a reservation, and a busy week needs a
 * stock take rather than this badge.
 */
export default function StockBadge({ quantity, needed = null, unit = null }) {
  const held = parseFloat(quantity) || 0;

  // A count below nought is a count that has gone wrong: stock taken without
  // being recorded, or one use recorded twice. It is said rather than hidden,
  // because it is the row a stock take has to start at — and it certainly
  // must not be read as "none to order".
  if (held < 0) {
    return (
      <span className={`${styles.stockBadge} ${styles.stockBadgeNeg}`}
        title="The count has gone below nought, so it is wrong. Somebody has taken stock without recording it, or a use has been recorded twice.">
        {amount(held)} in stock
      </span>
    );
  }

  // Nothing held says nothing at all. Most of a price list of thousands is
  // bought in per job, and "0 in stock" down every row would bury the few
  // that are worth seeing.
  if (held === 0) return null;

  const suffix = unit && unit !== 'each' ? ` ${unit}` : '';

  if (needed == null) {
    return (
      <span className={styles.stockBadge}
        title="Held across the warehouse and the vans. Nothing is set aside — another job may be counting on the same ones.">
        {amount(held)}{suffix} in stock
      </span>
    );
  }

  const short = (parseFloat(needed) || 0) - held;
  // Enough to cover the line, so there is nothing to buy and the badge says
  // the whole answer in one word rather than making somebody do the sum.
  if (short <= 0) {
    return (
      <span className={styles.stockBadge}
        title={`${amount(held)}${suffix} held across the warehouse and the vans — enough for this line. Nothing is set aside, so another job may be counting on the same ones.`}>
        In stock ({amount(held)}{suffix})
      </span>
    );
  }
  return (
    <span className={styles.stockBadge}
      title={`${amount(held)}${suffix} held across the warehouse and the vans. Nothing is set aside, so another job may be counting on the same ones.`}>
      {amount(held)}{suffix} in stock · order {amount(short)}{suffix}
    </span>
  );
}
