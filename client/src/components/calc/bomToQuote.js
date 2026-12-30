/**
 * What a calculator worked out, onto a job.
 *
 * Two things can be done with a finished take-off, and they answer different
 * questions:
 *
 *   quoteFromBom  — this job, this fence. One line on the quote at the
 *                   calculated price, with every product's Quote Description
 *                   under it, and the materials still there to be ordered.
 *   kitFromBom    — a standard build worth keeping. A kit product on the
 *                   Price List, priced from its parts, quotable like any
 *                   other line.
 *
 * The quote path goes through a proposal rather than writing line items
 * directly, and that is the whole point of it. A proposal already becomes ONE
 * line named after the scope, already builds the quote's description from each
 * product's Quote Description, already carries cost through to the quote so
 * the margin is real, and an accepted quote already explodes a proposal back
 * into the products it was priced from — which is what puts the posts and the
 * palings on the materials list. Writing the line items straight onto the
 * quote would get the single line and quietly lose every one of the rest: the
 * fence would reach the crew as one line reading "Paling Fence" with nothing
 * to order against it.
 */

/** Cents, as every price in this app is kept. */
const c = n => Math.max(0, Math.round(Number(n) || 0));

/**
 * A calculator's priced lines as a proposal, converted to a draft quote.
 *
 * `lines` are what priceUp gives back: a label, a quantity, and the Price List
 * product behind it. A line with no product picked yet is left out rather than
 * quoted at nothing — a fence missing its palings should come up short and
 * obvious, not quietly cheap.
 *
 * `labour` is [{ label, quantity, charge, cost }] in cents per unit.
 *
 * Returns the created quote.
 */
export async function proposalFromBom(api, { jobId, name, lines, labour = [], quotePrice = null, quoteWording = null, mediaProductId = null, drawing = null, moreDrawings = null }) {
  const products = lines
    .filter(l => l.product && Number(l.qty) > 0)
    .map(l => ({
      product_id: l.product.id,
      // The product's own name, not the calculator's label for the slot it
      // fills. "Posts 2400mm or longer" is how the take-off thinks; the
      // proposal is a list of things we are buying.
      description: l.product.name,
      product_name: l.product.name,
      quantity: l.qty,
      // No cost on the product means cost = charge, the same rule as labour
      // below: a product whose cost nobody has filled in should show no
      // margin, not all of it. A proposal that overstates margin is one
      // somebody discounts against.
      cost_price: c(l.product.cost_price) || c(l.product.unit_price),
      charge_price: c(l.product.unit_price),
    }));

  const labourLines = labour
    .filter(l => Number(l.quantity) > 0 && c(l.charge) > 0)
    .map(l => ({
      label: l.label,
      quantity: Number(l.quantity),
      charge_rate: c(l.charge),
      // No cost rate set means cost = charge: no margin on labour rather than
      // all of it. Understating margin cannot cause an underquote; overstating
      // it can.
      cost_rate: c(l.cost) > 0 ? c(l.cost) : c(l.charge),
    }));

  const { data: proposal } = await api.post(`/jobs/${jobId}/proposals`, { name });
  const { data: filled } = await api.put(`/jobs/${jobId}/proposals/${proposal.id}`, {
    name,
    products: products.length ? products : [],
    labour: labourLines,
    // The calculator's own figure, where one is being insisted on. Left null,
    // the proposal adds its lines up, which is the same number.
    quote_price: quotePrice == null ? '' : c(quotePrice),
    // { main, inclusions[], exclusions[] }: how the scope reads on the quote,
    // in place of a bullet per product. Left out, the bullets it is.
    ...(quoteWording ? { quote_wording: quoteWording } : {}),
    // The quote line's own pictures, e.g. a fence style's install photo and
    // technical drawing (utils/quoteLineMedia.js on the server).
    ...(mediaProductId ? { media_product_id: mediaProductId } : {}),
    // A technical drawing drawn for this line (a PNG data URL), e.g. the
    // Fence calculator's. On the quote it comes before any brochure.
    ...(drawing ? { drawing } : {}),
    // Drawings after the first, [{ title, png }]: the Deck calculator's
    // joists, and bearers and piles views (Kyle, 30/12/2026).
    ...(drawing && moreDrawings?.length ? { more_drawings: moreDrawings } : {}),
  });
  return filled || proposal;
}

/**
 * The same take-off, straight onto a quote.
 *
 * Stops at the proposal when `asQuote` is false, which is what the job page
 * offers: priced work can sit with the job's other proposals and be raised as
 * one quote later. Quoting each scope the moment it is worked out is how a
 * customer ends up with four quotes for one job.
 *
 * Returns { quote } when it quoted, { proposal } when it did not.
 */
// quoteId: add to that quote rather than raising a new one, e.g. the
// presenter opened from a quote, or the second item priced for one.
export async function quoteFromBom(api, { asQuote = true, quoteId = null, ...opts }) {
  const proposal = await proposalFromBom(api, opts);
  if (!asQuote) return { proposal };
  const { data } = await api.post(`/jobs/${opts.jobId}/proposals/to-quote`, {
    proposal_ids: [proposal.id],
    ...(quoteId ? { quote_id: quoteId } : {}),
  });
  return { ...data, proposal };
}

/**
 * The same take-off as a kit on the Price List.
 *
 * For a build done the same way often enough to be a product in its own
 * right — a standard 1.8m run with a gate — so it can be quoted without
 * running the calculator again. The price is rolled up from the parts by the
 * products API, so it is right on the day and stays right.
 *
 * Labour is not part of a kit: a kit is a bill of materials, and the hours to
 * put it up belong to the job it is put up on.
 */
export async function kitFromBom(api, { name, quoteDescription, unit = 'each', lines }) {
  const components = lines
    .filter(l => l.product && Number(l.qty) > 0)
    .map(l => ({ component_id: l.product.id, quantity: Number(l.qty) }));
  if (!components.length) throw new Error('Nothing to put in the kit');

  const { data } = await api.post('/products', {
    name,
    quote_description: quoteDescription || null,
    unit,
    components,
  });
  return data;
}

/**
 * The wording a kit should carry onto a quote.
 *
 * The same bullets a proposal would have produced, so a build quoted as a kit
 * and the same build quoted off the calculator read identically to the
 * customer. Falls back to the product's name where it has no Quote
 * Description, and says nothing twice.
 */
export function describeBom(lines) {
  const seen = [];
  for (const l of lines) {
    if (!l.product || !(Number(l.qty) > 0)) continue;
    const text = String(l.product.quote_description || l.product.name || '').trim();
    if (text && !seen.includes(text)) seen.push(text);
  }
  return seen.join('\n');
}
