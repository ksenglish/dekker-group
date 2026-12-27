// Which product's picture and brochures a quote line shows.
//
// A line for one product shows that product's. A bundle has nothing of its
// own to show, which is why a heat pump quoted off the calculator came out
// with no thumbnail and no brochure while the same unit quoted by itself had
// both (Kyle, 23/12/2026). So:
//
//   - A line raised from a calculator (one line for a proposal, no product of
//     its own) takes its picture from the products in that proposal: the
//     dearest one with a picture, which on a heat pump install is the unit,
//     not the copper pipe.
//   - A kit on the Price List with no picture of its own does the same with
//     its components.
//   - Every brochure in the bundle comes with it, the unit's first, and each
//     product's own picture and brochure still win when it has them.
//   - A proposal can name its own pictures (job_proposals.media_product_id,
//     Kyle 26/12/2026): a fence style's real install photo as the thumbnail
//     and its technical drawing as the first brochure. They win over the
//     parts'.
//   - A proposal can carry a drawing of its own (job_proposals.drawing_base64,
//     Kyle 28/12/2026): the Fence calculator draws the fence from what was
//     picked. It is the line's technical drawing, ahead of every brochure,
//     and it replaces the style's uploaded one.
//
// Returns, per line, { picture: productId|null, brochures: [productId],
// drawing: proposalId|null }.
const pool = require('../db/pool');

const HAS_MEDIA = `(p.media_key IS NOT NULL OR p.media_base64 IS NOT NULL)`;
const HAS_BROCHURE = `(p.brochure_key IS NOT NULL OR p.brochure_base64 IS NOT NULL)`;

async function resolveLineMedia(items, db = pool) {
  const productIds = [...new Set(items.map(i => i.product_id).filter(Boolean))];
  const proposalIds = [...new Set(items.filter(i => !i.product_id && i.proposal_id).map(i => i.proposal_id))];

  // What each product has, and what a kit is made of.
  const own = new Map();
  if (productIds.length) {
    const { rows } = await db.query(
      `SELECT p.id, ${HAS_MEDIA} AS has_media, ${HAS_BROCHURE} AS has_brochure
         FROM products p WHERE p.id = ANY($1)`, [productIds]);
    rows.forEach(r => own.set(r.id, r));
  }

  // The parts of a bundle, dearest first: a kit's components, a proposal's
  // products. A part no longer on the Price List is skipped.
  const parts = new Map();
  const addPart = (key, r) => { if (!parts.has(key)) parts.set(key, []); parts.get(key).push(r); };
  if (productIds.length) {
    const { rows } = await db.query(
      `SELECT c.parent_id AS owner, p.id, ${HAS_MEDIA} AS has_media, ${HAS_BROCHURE} AS has_brochure
         FROM product_components c JOIN products p ON p.id = c.component_id
        WHERE c.parent_id = ANY($1)
        ORDER BY c.parent_id, COALESCE(p.unit_price, 0) * c.quantity DESC, p.name`, [productIds]);
    rows.forEach(r => addPart(`k:${r.owner}`, r));
  }
  const media = new Map();
  if (proposalIds.length) {
    const { rows: m } = await db.query(
      `SELECT jp.id AS owner, p.id, ${HAS_MEDIA} AS has_media, ${HAS_BROCHURE} AS has_brochure
         FROM job_proposals jp JOIN products p ON p.id = jp.media_product_id
        WHERE jp.id = ANY($1)`, [proposalIds]);
    m.forEach(r => media.set(r.owner, r));
  }
  const drawn = new Set();
  if (proposalIds.length) {
    const { rows: d } = await db.query(
      'SELECT id FROM job_proposals WHERE id = ANY($1) AND drawing_base64 IS NOT NULL', [proposalIds]);
    d.forEach(r => drawn.add(r.id));
  }
  if (proposalIds.length) {
    const { rows } = await db.query(
      `SELECT pp.proposal_id AS owner, p.id, ${HAS_MEDIA} AS has_media, ${HAS_BROCHURE} AS has_brochure
         FROM job_proposal_products pp JOIN products p ON p.id = pp.product_id
        WHERE pp.proposal_id = ANY($1) AND pp.quantity > 0
        ORDER BY pp.proposal_id, pp.charge_price * pp.quantity DESC, pp.sort_order`, [proposalIds]);
    rows.forEach(r => addPart(`p:${r.owner}`, r));
  }

  return items.map(i => {
    const self = i.product_id ? own.get(i.product_id) : null;
    const inside = i.product_id ? (parts.get(`k:${i.product_id}`) || [])
      : i.proposal_id ? (parts.get(`p:${i.proposal_id}`) || []) : [];
    const style = !i.product_id && i.proposal_id ? media.get(i.proposal_id) : null;
    const picture = self?.has_media ? self.id
      : style?.has_media ? style.id
      : (inside.find(r => r.has_media)?.id || null);
    const brochures = [];
    if (self?.has_brochure) brochures.push(self.id);
    const drawing = !i.product_id && i.proposal_id && drawn.has(i.proposal_id) ? i.proposal_id : null;
    // The drawing drawn for the line replaces the style's uploaded one.
    if (style?.has_brochure && !drawing) brochures.push(style.id);
    for (const r of inside) if (r.has_brochure && !brochures.includes(r.id)) brochures.push(r.id);
    return { picture, brochures, drawing };
  });
}

// Whether a product's brochure is reachable from a quote's lines: the check
// the customer's brochure link makes before serving one.
async function quoteOffersBrochure(quoteId, productId, db = pool) {
  const { rows } = await db.query(
    'SELECT product_id, proposal_id FROM line_items WHERE quote_id = $1', [quoteId]);
  const resolved = await resolveLineMedia(rows, db);
  return resolved.some(r => r.brochures.includes(productId));
}

module.exports = { resolveLineMedia, quoteOffersBrochure };
