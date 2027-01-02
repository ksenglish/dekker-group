import { planDeckShape, spansAt, areaOfPoly, perimeterOfPoly, COLOURS } from './deckPlan';
import { productExtra } from './palingFence.js';

// A whole deck, not just its boards (Kyle, 29/12/2026): the decking of any
// kind, the joists it sits on, the bearers under those, and the piles the
// bearers sit on at whatever height the deck is off the ground.
//
// The figures below are STARTING POINTS based on NZS 3604 for a domestic deck
// (SG8 H3.2 joists and bearers, H5 piles, 2 kPa floor load). They are not an
// engineer's design and they are not the business's rules until Kyle says so.
// Every one is editable in Presenter Setup › Deck calculator, which is where
// the real ones live. This file is the arithmetic those numbers feed.
//
// How the deck goes together, and the words used for it here:
//   boards  run one way ("the board axis"),
//   joists  run across the boards, spaced along the board axis,
//   bearers run across the joists (so along the board axis), spaced so no
//           joist spans further than it can,
//   piles   sit under the bearers, spaced so no bearer spans further than it
//           can, and are as long as the deck is high plus the hole.
//
// How Kyle builds them (30/12/2026):
//   - joists are always 150x50, at 450mm centres, or 600mm under any 32mm
//     thick decking;
//   - bearers are 150x50, a doubled 150x50, or 100x100, whichever does the
//     job for the least, at the height the deck is (a low deck has no room
//     for a 150 deep bearer under a 150 deep joist);
//   - 150x50 and 100x100 come in 4.8m and 6m lengths, and the cutting list
//     buys whichever mix of the two wastes least;
//   - decking screws are 2 a board at every joist, and the job is costed for
//     the screws it uses, not the boxes they come in. The boxes are what's
//     ordered; what's left over is known, and goes to the next job.

export const SPEC_VERSION = 2;

/** Composite, pine, hardwood: the first thing asked. */
export const DECK_GROUPS = [
  { key: 'composite', label: 'Composite decking', sub: 'Ekodeck, no oiling, hidden fixings', match: ['composite', 'ekodeck', 'eko deck'] },
  { key: 'pine', label: 'Pine decking', sub: 'H3.2 radiata, the everyday deck', match: ['pine', 'radiata'] },
  { key: 'hardwood', label: 'Hardwood decking', sub: 'Kwila, Garapa, Hopea', match: ['hardwood'] },
];

const lengths = (...mm) => mm.map(v => ({ mm: v, productId: null }));

export const DEFAULT_DECK_SPEC = {
  version: SPEC_VERSION,
  rules: {
    // Joist centres: this, or the wider spacing under thick decking.
    joistSpacingMm: 450,
    thickBoardMm: 32,
    thickJoistSpacingMm: 600,
    // Piles never further apart than this along a bearer, whatever the bearer
    // could span.
    maxPileSpacingMm: 1800,
    // How far a pile goes into the ground, and the concrete round it.
    pileEmbedMm: 450,
    concreteBagsPerPile: 2,
    // Taller than this above the ground and the pile is braced.
    bracedOverMm: 600,
    bracesPerBracedPile: 0.5,
    // Heights worth a warning: a barrier is needed over 1m (Building Code F4),
    // and over 1.5m a deck usually needs building consent.
    barrierOverMm: 1000,
    consentOverMm: 1500,
    // Fixings: joist to boundary joist, joist to bearer, bearer to pile.
    hangersPerJoist: 2,
    fixingsPerCrossing: 1,
    fixingsPerPile: 2,
    // A picture frame board lies along a joist rather than across them, so
    // it's screwed down every so far instead of at each joist.
    frameScrewEveryMm: 300,
    // Over-order on framing timber bought by the metre. Timber bought in
    // lengths is cut from those lengths, so it carries its own offcuts.
    timberWastePct: 10,
    // Timber decking, bought in random lengths: the allowance for offcuts on
    // top of what the deck covers, ordered and charged to the customer, as
    // the offcuts go on the job. It typically runs 10 to 20% (Kyle, 2/1/2027).
    deckingOffcutPct: 15,
  },
  // The framing timber and the lengths it comes in. Joists and bearers of the
  // same size are cut from the same order.
  timber: [
    { size: '150x50', depthMm: 150, widthMm: 50, lengths: lengths(4800, 6000) },
    { size: '100x100', depthMm: 100, widthMm: 100, lengths: lengths(4800, 6000) },
  ],
  // The joist: always 150x50. How far it spans at each spacing.
  joist: { size: '150x50', maxSpanMm: 2400, maxSpanWideMm: 2100 },
  // The bearers the calculator chooses between, and how far each spans
  // between piles.
  bearers: [
    { key: '150x50', label: '150x50', size: '150x50', ply: 1, maxSpanMm: 1200 },
    { key: '2x150x50', label: 'Double 150x50', size: '150x50', ply: 2, maxSpanMm: 1800 },
    { key: '100x100', label: '100x100', size: '100x100', ply: 1, maxSpanMm: 1300 },
  ],
  // The pile, bought in lengths.
  pile: {
    label: '125x125 H5 pile',
    sizeMm: 125,
    lengths: lengths(1200, 1800, 2400, 3000),
  },
  components: {
    concrete: { label: 'Concrete (20kg bags)', productId: null },
    brace: { label: 'Pile brace', productId: null },
    hanger: { label: 'Joist hangers', productId: null },
    joistFixing: { label: 'Joist to bearer fixings', productId: null },
    pileFixing: { label: 'Bearer to pile fixings', productId: null },
  },
  // The decking, in three groups. `kind: 'ekodeck'` is the Ekodeck Designer
  // Series the calculator has always done, priced off the colour picked. The
  // rest are boards bought in a length, screwed down so many to a joist.
  // `match` finds the board's picture: the Sales Presenter category under
  // Landscaping › Decking with that word in its name.
  boards: [
    { key: 'ekodeck', group: 'composite', label: 'Ekodeck Designer Series', sub: '137 x 23, hidden clips', kind: 'ekodeck',
      widthMm: 137, gapMm: 6, thicknessMm: 23, lengthMm: 5400, match: 'ekodeck',
      productId: null, fixingProductId: null, screwsPerCrossing: 0, screwsPerPack: 1 },
    { key: 'pine140x32', group: 'pine', label: 'Pine 140 x 32', sub: 'H3.2, joists at 600', kind: 'timber',
      widthMm: 140, gapMm: 4, thicknessMm: 32, lengthMm: 4800, match: '140x32',
      productId: null, fixingProductId: null, screwsPerCrossing: 2, screwsPerPack: 500 },
    { key: 'pine90x19', group: 'pine', label: 'Pine 90 x 19', sub: 'H3.2, joists at 450', kind: 'timber',
      widthMm: 90, gapMm: 4, thicknessMm: 19, lengthMm: 4800, match: '90x19',
      productId: null, fixingProductId: null, screwsPerCrossing: 2, screwsPerPack: 500 },
    { key: 'kwila140x19', group: 'hardwood', label: 'Kwila 140 x 19', sub: 'Hardwood, oiled', kind: 'timber',
      widthMm: 140, gapMm: 5, thicknessMm: 19, lengthMm: 5400, match: 'kwila',
      productId: null, fixingProductId: null, screwsPerCrossing: 2, screwsPerPack: 500 },
    { key: 'garapa140x19', group: 'hardwood', label: 'Garapa 140 x 19', sub: 'Hardwood, golden', kind: 'timber',
      widthMm: 140, gapMm: 5, thicknessMm: 19, lengthMm: 5400, match: 'garapa',
      productId: null, fixingProductId: null, screwsPerCrossing: 2, screwsPerPack: 500 },
    { key: 'hopea140x19', group: 'hardwood', label: 'Hopea 140 x 19', sub: 'Hardwood', kind: 'timber',
      widthMm: 140, gapMm: 5, thicknessMm: 19, lengthMm: 5400, match: 'hopea',
      productId: null, fixingProductId: null, screwsPerCrossing: 2, screwsPerPack: 500 },
  ],
  // Charged and cost, dollars. Nothing until Kyle sets them, so a deck
  // without labour says so rather than looking cheap.
  labour: { perM2: 0, costPerM2: 0, perPile: 0, costPerPile: 0 },
  // Taking an old deck out, a skip bin for it, and staining or oiling a
  // timber deck (Kyle, 29/12/2026): each its own line on the quote, like the
  // fence's. Dollars; nothing until Kyle sets them.
  // productId (Kyle, 30/12/2026): a Price List product in place of the rate,
  // whose price, cost and picture the quote line takes, like a skip bin's.
  demolition: { perM2: 0, costPerM2: 0, productId: null },
  // About 0.2m³ of broken-up deck, frame and all, per square metre.
  disposal: {
    wastePerM2: 0.2,
    bins: [
      { id: 'bin3', m3: 3, price: 0, cost: 0, productId: null },
      { id: 'bin6', m3: 6, price: 0, cost: 0, productId: null },
      { id: 'bin9', m3: 9, price: 0, cost: 0, productId: null },
    ],
  },
  painting: { perM2: 0, costPerM2: 0, productId: null },
};

const pos = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const nonNeg = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
const list = (v, d) => (Array.isArray(v) && v.length ? v : d);

function readLengths(v, d) {
  return list(v, d).map(l => ({ mm: pos(l?.mm, 0), productId: l?.productId || null }))
    .filter(l => l.mm > 0).sort((a, b) => a.mm - b.mm);
}

function readTimber(t, d = {}) {
  return {
    size: String(t?.size || d.size || '').trim(),
    depthMm: pos(t?.depthMm, d.depthMm || 150),
    widthMm: pos(t?.widthMm, d.widthMm || 50),
    lengths: readLengths(t?.lengths, d.lengths || lengths(4800, 6000)),
  };
}

function readBearer(b, d = {}) {
  return {
    key: String(b?.key || d.key || `bearer-${Math.random().toString(36).slice(2, 7)}`),
    label: String(b?.label || d.label || b?.size || ''),
    size: String(b?.size || d.size || '').trim(),
    ply: Math.max(1, Math.min(3, Math.round(pos(b?.ply, d.ply || 1)))),
    maxSpanMm: pos(b?.maxSpanMm, d.maxSpanMm || 1200),
  };
}

function readBoard(b, d = {}) {
  const group = DECK_GROUPS.some(g => g.key === b?.group) ? b.group
    : (d.group || (b?.kind === 'ekodeck' ? 'composite' : 'pine'));
  return {
    key: String(b?.key || d.key || `board-${Math.random().toString(36).slice(2, 7)}`),
    group,
    label: String(b?.label ?? d.label ?? 'Decking'),
    sub: String(b?.sub ?? d.sub ?? ''),
    kind: b?.kind === 'ekodeck' ? 'ekodeck' : (d.kind === 'ekodeck' && !b?.kind ? 'ekodeck' : 'timber'),
    widthMm: pos(b?.widthMm, d.widthMm || 140),
    gapMm: nonNeg(b?.gapMm, d.gapMm ?? 4),
    thicknessMm: pos(b?.thicknessMm, d.thicknessMm || 32),
    lengthMm: pos(b?.lengthMm, d.lengthMm || 4800),
    match: String(b?.match ?? d.match ?? '').trim(),
    // A Sales Presenter category picked for its picture, in place of `match`.
    categoryId: b?.categoryId || null,
    productId: b?.productId || null,
    // A photo of a finished deck in this decking (Kyle, 2/1/2027), kept on a
    // product of its own off the Price List like the fence's install photos:
    // the answer's picture and the quote line's thumbnail. None: the
    // decking product's own picture.
    mediaProductId: b?.mediaProductId || null,
    fixingProductId: b?.fixingProductId || null,
    screwsPerCrossing: nonNeg(b?.screwsPerCrossing, d.screwsPerCrossing ?? 2),
    screwsPerPack: pos(b?.screwsPerPack, d.screwsPerPack || 1),
  };
}

/**
 * The spec as stored, with anything missing filled from the defaults.
 *
 * A spec saved before Kyle's 30/12/2026 rules (no `version`) keeps its
 * prices, labour, piles, parts and extras, and the product picked for any
 * decking that's still on the list. Its joists, bearers and decking list are
 * the new ones, and its concrete goes to 2 bags a pile: those are the rules
 * that changed.
 */
export function readDeckSpec(stored) {
  const raw = stored && typeof stored === 'object' ? stored : {};
  const D = DEFAULT_DECK_SPEC;
  const old = raw.version !== SPEC_VERSION && Object.keys(raw).length > 0;
  const s = old ? {
    ...raw,
    rules: { ...(raw.rules || {}), concreteBagsPerPile: undefined, joistSpacingMm: undefined },
    timber: undefined, joist: undefined, bearers: undefined,
    boards: D.boards.map(b => {
      const was = (raw.boards || []).find(o => o?.key === b.key);
      return was ? { ...b, productId: was.productId || null, mediaProductId: was.mediaProductId || null, fixingProductId: was.fixingProductId || null } : b;
    }),
  } : raw;
  const timber = list(s.timber, D.timber).map(t => readTimber(t, D.timber.find(d => d.size === t?.size)))
    .filter(t => t.size);
  const bearers = list(s.bearers, D.bearers).map(b => readBearer(b, D.bearers.find(d => d.key === b?.key)))
    .filter(b => b.size);
  return {
    version: SPEC_VERSION,
    rules: Object.fromEntries(Object.entries(D.rules).map(([k, v]) => [k, nonNeg(s.rules?.[k], v)])),
    timber,
    joist: {
      size: String(s.joist?.size || D.joist.size),
      maxSpanMm: pos(s.joist?.maxSpanMm, D.joist.maxSpanMm),
      maxSpanWideMm: pos(s.joist?.maxSpanWideMm, D.joist.maxSpanWideMm),
    },
    bearers,
    pile: { label: String(s.pile?.label || D.pile.label), sizeMm: pos(s.pile?.sizeMm, D.pile.sizeMm),
      lengths: readLengths(s.pile?.lengths, D.pile.lengths) },
    components: Object.fromEntries(Object.keys(D.components)
      .map(k => [k, { ...D.components[k], productId: s.components?.[k]?.productId || null }])),
    boards: list(s.boards, D.boards).map(b => readBoard(b, D.boards.find(d => d.key === b?.key))),
    labour: Object.fromEntries(Object.entries(D.labour).map(([k, v]) => [k, nonNeg(s.labour?.[k], v)])),
    demolition: { ...Object.fromEntries(Object.entries(D.demolition).filter(([k]) => k !== 'productId').map(([k, v]) => [k, nonNeg(s.demolition?.[k], v)])),
      productId: s.demolition?.productId || null },
    disposal: {
      wastePerM2: nonNeg(s.disposal?.wastePerM2, D.disposal.wastePerM2),
      bins: (Array.isArray(s.disposal?.bins) ? s.disposal.bins : D.disposal.bins)
        .map((b, i) => ({ id: String(b?.id || `bin${i}`), m3: pos(b?.m3, 0), price: nonNeg(b?.price, 0),
          cost: nonNeg(b?.cost, 0), productId: b?.productId || null }))
        .filter(b => b.m3 > 0).sort((a, b) => a.m3 - b.m3),
    },
    painting: { ...Object.fromEntries(Object.entries(D.painting).filter(([k]) => k !== 'productId').map(([k, v]) => [k, nonNeg(s.painting?.[k], v)])),
      productId: s.painting?.productId || null },
  };
}

/** Joist centres for a decking: wider under thick boards. */
export function joistSpacingFor(board, rules) {
  const r = rules || DEFAULT_DECK_SPEC.rules;
  return board && board.thicknessMm >= r.thickBoardMm ? r.thickJoistSpacingMm : r.joistSpacingMm;
}

/** The decking in a group, in the order set up. */
export function boardsIn(spec, group) {
  return readDeckSpec(spec).boards.filter(b => b.group === group);
}

/**
 * The Sales Presenter category whose picture goes with a decking or a group:
 * the one picked in Setup, or the first under Landscaping › Decking whose name
 * has the board's word in it. `categories` is that list, { id, name, image }.
 */
export function pictureFor(item, categories = []) {
  if (!item || !categories.length) return null;
  if (item.categoryId) {
    const c = categories.find(x => x.id === item.categoryId);
    if (c?.image) return c.image;
  }
  const words = Array.isArray(item.match) ? item.match : [item.match].filter(Boolean);
  const norm = v => String(v || '').toLowerCase().replace(/\s+/g, '').replace(/×/g, 'x');
  for (const w of words) {
    const c = categories.find(x => x.image && norm(x.name).includes(norm(w)));
    if (c) return c.image;
  }
  return null;
}

// ── The extras: demolition, a skip bin, staining (Kyle, 29/12/2026) ────────
//
// Each is its own line on the quote, with its own wording, the same as the
// fence calculator's. An extra with no rate set says so (unpriced) and is
// left off the quote rather than going on at nothing.

const r2 = v => Math.round(v * 100) / 100;

export function demolishDeckLine({ m2, spec, products = [] }) {
  if (!(m2 > 0)) return null;
  const d = readDeckSpec(spec).demolition;
  const own = productExtra({ productId: d.productId, products, qty: m2, key: 'demolish' });
  if (own) {
    return {
      ...own, m2, mediaProductId: own.product.id, unpriced: own.exGst <= 0,
      wording: {
        main: `Demolish and remove the existing deck, about ${r2(m2)}m², frame and piles included.`,
        inclusions: ['Old piles pulled or cut below ground level'],
        exclusions: [],
      },
    };
  }
  return {
    m2,
    labour: [{ label: 'Demolish and remove the existing deck', quantity: r2(m2),
      charge: Math.round(d.perM2 * 100), cost: Math.round(d.costPerM2 * 100) }],
    lines: [],
    exGst: Math.round(d.perM2 * 100 * m2),
    wording: {
      main: `Demolish and remove the existing deck, about ${r2(m2)}m², frame and piles included.`,
      inclusions: ['Old piles pulled or cut below ground level'],
      exclusions: [],
    },
    unpriced: !(d.perM2 > 0),
  };
}

/** The smallest bin that holds the waste; the biggest, as many as it takes, if none does. */
export function deckBins({ m2, spec }) {
  if (!(m2 > 0)) return null;
  const { wastePerM2, bins } = readDeckSpec(spec).disposal;
  if (!bins.length) return null;
  const volume = r2(m2 * wastePerM2);
  const fits = bins.find(b => b.m3 >= volume);
  if (fits) return { bin: fits, count: 1, volume };
  const biggest = bins[bins.length - 1];
  return { bin: biggest, count: Math.ceil(volume / biggest.m3), volume };
}

export function deckDisposalLine({ m2, spec, products = [] }) {
  const pick = deckBins({ m2, spec });
  if (!pick) return null;
  const { bin, count, volume } = pick;
  const product = bin.productId ? products.find(p => p.id === bin.productId) : null;
  const name = `${bin.m3}m³ skip bin`;
  const lines = product ? [{ key: 'bin', label: product.name, qty: count, product,
    unitPrice: product.unit_price || 0, total: (product.unit_price || 0) * count }] : [];
  const labour = product ? [] : [{ label: name, quantity: count,
    charge: Math.round(bin.price * 100), cost: Math.round(bin.cost * 100) }];
  const exGst = product ? (product.unit_price || 0) * count : Math.round(bin.price * 100) * count;
  return {
    lines, labour, exGst, name, count, volume, bin,
    wording: {
      main: `Supply ${count === 1 ? 'a' : count} ${name}${count === 1 ? '' : 's'} and dispose of the old deck (about ${volume}m³ of waste).`,
      inclusions: ['Skip bin delivery and collection', 'Disposal fees for the old deck'],
      exclusions: [],
    },
    unpriced: exGst <= 0,
  };
}

/** Staining or oiling a timber deck's surface. */
export function deckPaintLine({ m2, spec, products = [] }) {
  if (!(m2 > 0)) return null;
  const p = readDeckSpec(spec).painting;
  const own = productExtra({ productId: p.productId, products, qty: m2, key: 'paint' });
  if (own) {
    return {
      ...own, m2: r2(m2), mediaProductId: own.product.id, unpriced: own.exGst <= 0,
      wording: {
        main: `Stain or oil the new decking (${r2(m2)}m²).`,
        inclusions: ['Two coats of stain or decking oil'],
        exclusions: ['Colour is the customer\'s choice, confirmed before we start', 'Recoating in later years'],
      },
    };
  }
  return {
    m2: r2(m2),
    labour: [{ label: 'Stain or oil the decking', quantity: r2(m2),
      charge: Math.round(p.perM2 * 100), cost: Math.round(p.costPerM2 * 100) }],
    lines: [],
    exGst: Math.round(p.perM2 * 100 * m2),
    wording: {
      main: `Stain or oil the new decking (${r2(m2)}m²).`,
      inclusions: ['Two coats of stain or decking oil'],
      exclusions: ['Colour is the customer\'s choice, confirmed before we start', 'Recoating in later years'],
    },
    unpriced: !(p.perM2 > 0),
  };
}

// ── Cutting members from stock lengths ──────────────────────────────────────

/**
 * Pieces of timber cut from the lengths it comes in, buying the mix that
 * costs least (Kyle, 30/12/2026: 150x50 is 4.8m or 6m).
 *
 * `stock` is one length in mm, or [{ mm, price }]. A price is what a length
 * costs; with none, lengths are compared by how long they are, so the answer
 * is the mix that wastes least. A piece longer than the longest length is
 * joined over a support, so it's split into equal parts that each fit.
 *
 * First fit, longest piece first, tried with each length as the one to open
 * first, and every length then swapped for the cheapest one its pieces still
 * fit in. stock of 0 (or none) means bought by the metre.
 */
export function cutFromStock(piecesMm, stock, wastePct = 0) {
  const options = (Array.isArray(stock) ? stock : [{ mm: stock }])
    .map(o => ({ mm: Number(o?.mm) || 0, price: Number(o?.price) || 0, productId: o?.productId || null }))
    .filter(o => o.mm > 0).sort((a, b) => a.mm - b.mm);
  const pieces = piecesMm.filter(p => p > 0);
  const totalMm = pieces.reduce((t, p) => t + p, 0);
  const none = { lengths: 0, metres: 0, totalMm, byLength: [], wasteMm: 0, cost: 0 };
  if (!pieces.length) return { ...none, totalMm: 0 };
  if (!options.length) {
    return { ...none, metres: Math.ceil((totalMm / 1000) * (1 + wastePct / 100)) };
  }
  const longest = options[options.length - 1].mm;
  const priced = options.filter(o => o.price > 0);
  const rate = priced.length ? priced.reduce((t, o) => t + o.price / o.mm, 0) / priced.length : 1;
  const priceOf = o => (o.price > 0 ? o.price : o.mm * rate);

  const parts = [];
  for (const p of pieces) {
    const n = Math.ceil(p / longest - 1e-9);
    for (let i = 0; i < n; i++) parts.push(p / n);
  }
  parts.sort((a, b) => b - a);

  const pack = first => {
    const bins = [];
    for (const p of parts) {
      const room = bins.find(b => b.cap - b.used >= p - 0.5);
      if (room) room.used += p;
      else bins.push({ cap: p <= first + 0.5 ? first : longest, used: p });
    }
    // Each length as the cheapest one that still holds what's cut from it.
    const chosen = bins.map(b => options.filter(o => o.mm >= b.used - 0.5)
      .reduce((best, o) => (priceOf(o) < priceOf(best) || (priceOf(o) === priceOf(best) && o.mm < best.mm) ? o : best)));
    const cost = chosen.reduce((t, o) => t + priceOf(o), 0);
    const boughtMm = chosen.reduce((t, o) => t + o.mm, 0);
    return { chosen, cost, wasteMm: boughtMm - totalMm, boughtMm };
  };
  let best = null;
  for (const o of options) {
    const tryIt = pack(o.mm);
    if (!best || tryIt.cost < best.cost - 1e-6 || (Math.abs(tryIt.cost - best.cost) < 1e-6 && tryIt.wasteMm < best.wasteMm)) best = tryIt;
  }
  const counts = new Map();
  for (const o of best.chosen) counts.set(o.mm, (counts.get(o.mm) || 0) + 1);
  return {
    lengths: best.chosen.length,
    metres: Math.round(best.boughtMm / 100) / 10,
    totalMm,
    wasteMm: Math.round(best.wasteMm),
    cost: Math.round(best.cost),
    byLength: [...counts.entries()].sort((a, b) => b[0] - a[0])
      .map(([mm, count]) => ({ mm, count, productId: options.find(o => o.mm === mm)?.productId || null })),
  };
}

// ── The subframe ────────────────────────────────────────────────────────────

/** Height above ground at a point across the deck, between the two edges. */
function heightAt(c, c0, c1, near, far) {
  if (!(c1 > c0)) return near;
  const t = Math.min(1, Math.max(0, (c - c0) / (c1 - c0)));
  return near + (far - near) * t;
}

// What things cost when the Price List hasn't been set up for them yet, in
// cents: only ever used to compare one bearer against another, never priced.
const GUESS = { timberPerM3: 130000, pile: 3000, bag: 1000, brace: 2000 };

/**
 * The deck, drawn and dressed: board layout from deckPlan, then the joists,
 * bearers and piles under it.
 *
 * @param points        the outline, metres
 * @param boardKey      which decking, from spec.boards
 * @param heightNearMm  finished deck height above ground at the top/left edge
 *                      of the plan (usually the house side)
 * @param heightFarMm   the same at the opposite edge; the ground can fall away
 * @param bearerKey     a bearer to use in place of the one the calculator
 *                      would choose
 * @param products      the Price List, so the bearer chosen is the one that
 *                      really costs least; without it, the least timber and
 *                      piles
 */
export function deckTakeOff({
  points, closed = true, spec: stored, boardKey, design = 'plain', boardsAcross = true,
  heightNearMm = 400, heightFarMm = null, bearerKey = null, products = [],
}) {
  const spec = readDeckSpec(stored);
  const board = spec.boards.find(b => b.key === boardKey) || spec.boards[0];
  if (!board || !closed || !points || points.length < 3) return null;
  const joistSpacingMm = joistSpacingFor(board, spec.rules);
  const deck = planDeckShape({
    points, closed, pictureFrame: design === 'frame', boardsAcross,
    ...(board.kind === 'ekodeck' && joistSpacingMm === 450 ? {} : {
      board: { widthMm: board.widthMm, gapMm: board.gapMm, lengthMm: board.lengthMm }, joistSpacingMm,
    }),
  });
  if (!deck) return null;

  const find = id => (id ? products.find(p => p.id === id) || null : null);
  const timberOf = size => spec.timber.find(t => t.size === size) || null;
  // A size's lengths, with what each costs where it's on the Price List.
  const stockOf = t => (t ? t.lengths.map(l => ({
    mm: l.mm, productId: l.productId,
    price: find(l.productId)?.unit_price || (l.mm / 1000) * (t.depthMm * t.widthMm / 1e6) * GUESS.timberPerM3,
  })) : []);
  const jt = timberOf(spec.joist.size) || { size: spec.joist.size, depthMm: 150, widthMm: 50, lengths: [] };
  const joist = {
    size: jt.size, depthMm: jt.depthMm, widthMm: jt.widthMm,
    maxSpanMm: joistSpacingMm > DEFAULT_DECK_SPEC.rules.joistSpacingMm ? spec.joist.maxSpanWideMm : spec.joist.maxSpanMm,
  };
  const near = Math.max(0, Number(heightNearMm) || 0);
  const far = heightFarMm == null || heightFarMm === '' ? near : Math.max(0, Number(heightFarMm) || 0);

  // All in mm from here. Boards run along `axis`; joists across it.
  const axis = deck.layout.axis;                // 'x' or 'y'
  const cross = axis === 'x' ? 'y' : 'x';
  const outline = points.map(p => ({ x: p.x * 1000, y: p.y * 1000 }));
  const xs = outline.map(p => p.x); const ys = outline.map(p => p.y);
  const b = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  const a0 = axis === 'x' ? b.x0 : b.y0; const a1 = axis === 'x' ? b.x1 : b.y1;
  const c0 = axis === 'x' ? b.y0 : b.x0; const c1 = axis === 'x' ? b.y1 : b.x1;

  // ── Where bearers go: a line under every edge the joists end on, and more
  // between them until no joist spans further than it can. The same whatever
  // the bearer is.
  const supports = new Set([c0, c1]);
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i]; const q = outline[(i + 1) % outline.length];
    // An edge running along the board axis is somewhere joists stop.
    if (Math.abs(p[cross] - q[cross]) < 1 && Math.abs(p[axis] - q[axis]) > 1) supports.add(p[cross]);
  }
  const edges = [...supports].sort((m, n) => m - n);
  const lines = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const gap = edges[i + 1] - edges[i];
    const n = Math.max(1, Math.ceil(gap / joist.maxSpanMm - 1e-9));
    for (let k = 0; k < n; k++) lines.push(edges[i] + (gap * k) / n);
  }
  lines.push(edges[edges.length - 1]);

  const lengthsUp = spec.pile.lengths;
  // The bearers, piles and their lengths for one kind of bearer.
  const frameWith = bearer => {
    const half = bearer.widthMm / 2;
    const bearers = [];
    for (const at of lines) {
      // Set in so the bearer sits under the deck rather than half off its edge.
      const placed = Math.min(c1 - half, Math.max(c0 + half, at));
      // Spans along the bearer: whichever side of the line has more deck.
      const side = d => spansAt(outline, placed + d, axis);
      const total = sp => sp.reduce((t, s) => t + (s.to - s.from), 0);
      const above = side(-half + 1); const below = side(half - 1);
      const spans = total(above) >= total(below) ? above : below;
      if (spans.length) bearers.push({ at: placed, spans });
    }
    const pileSpacing = Math.min(bearer.maxSpanMm, spec.rules.maxPileSpacingMm || bearer.maxSpanMm);
    const pileHalf = spec.pile.sizeMm / 2;
    const piles = [];
    for (const br of bearers) {
      for (const sp of br.spans) {
        const from = sp.from + pileHalf; const to = sp.to - pileHalf;
        const len = Math.max(0, to - from);
        const n = Math.max(1, Math.ceil(len / pileSpacing - 1e-9));
        for (let k = 0; k <= n; k++) {
          const along = from + (len * k) / n;
          const pt = axis === 'x' ? { x: along, y: br.at } : { x: br.at, y: along };
          if (!piles.some(o => Math.hypot(o.x - pt.x, o.y - pt.y) < 150)) piles.push(pt);
        }
      }
    }
    const stack = board.thicknessMm + joist.depthMm + bearer.depthMm;
    let tooLow = false; let tooTall = false;
    const pileInfo = piles.map(p => {
      const h = heightAt(p[cross], c0, c1, near, far);
      const aboveMm = Math.round(h - stack);
      if (aboveMm < 0) tooLow = true;
      const needMm = Math.max(0, aboveMm) + spec.rules.pileEmbedMm;
      const stock = lengthsUp.find(l => l.mm >= needMm) || null;
      if (!stock) tooTall = true;
      return { ...p, heightMm: Math.round(h), aboveMm: Math.max(0, aboveMm), needMm, stockMm: stock?.mm || null,
        braced: aboveMm > spec.rules.bracedOverMm };
    });
    const byLength = new Map();
    for (const p of pileInfo) byLength.set(p.stockMm || 0, (byLength.get(p.stockMm || 0) || 0) + 1);
    const bracedPiles = pileInfo.filter(p => p.braced).length;
    const braces = bracedPiles ? Math.ceil(bracedPiles * spec.rules.bracesPerBracedPile) : 0;
    // Pieces of bearer timber: a doubled bearer is two of every piece.
    const pieces = bearers.flatMap(br => br.spans.map(s => s.to - s.from))
      .flatMap(len => Array.from({ length: bearer.ply }, () => len));
    // What it costs, to choose between bearers by.
    const cut = cutFromStock(pieces, stockOf(timberOf(bearer.size)), spec.rules.timberWastePct);
    const pileCost = pileInfo.reduce((t, p) => {
      const l = lengthsUp.find(x => x.mm === p.stockMm);
      return t + (find(l?.productId)?.unit_price || GUESS.pile);
    }, 0);
    const bagCost = find(spec.components.concrete.productId)?.unit_price || GUESS.bag;
    const braceCost = find(spec.components.brace.productId)?.unit_price || GUESS.brace;
    const cost = cut.cost + pileCost + pileInfo.length * spec.rules.concreteBagsPerPile * bagCost
      + braces * braceCost + pileInfo.length * Math.round(spec.labour.perPile * 100);
    return { bearer, bearers, pileInfo, pileSpacing, stack, tooLow, tooTall, byLength, bracedPiles, braces, pieces, cost };
  };

  // ── Which bearer: every one set up, at this height. One that doesn't fit
  // under the deck (too deep for how low it is) is out; of the rest, the one
  // that costs least, timber, piles, concrete and pile labour together.
  const tried = spec.bearers.map(opt => {
    const t = timberOf(opt.size);
    if (!t) return null;
    return frameWith({ ...opt, depthMm: t.depthMm, widthMm: t.widthMm * opt.ply });
  }).filter(Boolean);
  if (!tried.length) return null;
  const fits = tried.filter(f => !f.tooLow);
  const cheapest = fits.length
    ? fits.reduce((m, f) => (f.cost < m.cost ? f : m))
    : tried.reduce((m, f) => (f.stack < m.stack ? f : m));
  const asked = bearerKey ? tried.find(f => f.bearer.key === bearerKey) : null;
  const F = asked || cheapest;
  const bearer = F.bearer;
  const why = asked && asked !== cheapest ? 'Picked by hand'
    : !fits.length ? 'The shallowest, and the deck is still too low for it'
    : fits.length < tried.length ? `Costs least of the bearers that fit under a deck ${Math.min(near, far)}mm high`
    : 'Costs least at this height';

  // ── Joists: the board plan's own, continuous across the bearers, and a
  // boundary joist round every edge they don't already run along.
  const joistPieces = deck.layout.joists.flatMap(j => j.spans.map(s => (s.to - s.from) * 1000));
  const rimPieces = [];
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i]; const q = outline[(i + 1) % outline.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    const alongJoists = Math.abs(p[axis] - q[axis]) < 1;   // runs the way joists do
    const atEnd = alongJoists && (Math.abs(p[axis] - a0) < 1 || Math.abs(p[axis] - a1) < 1);
    if (len > 1 && !atEnd) rimPieces.push(len);
  }
  // ── A picture frame (Kyle, 2/1/2027): the decking butts into a frame board
  // across each end, so each end gets another joist (a nog) set in beside
  // the end joist, under where the decking stops, to fix the board ends and
  // the frame board to. Every edge running the joists' way has one: the two
  // ends, and the step of an L.
  const frameJoists = [];
  if (design === 'frame') {
    const inset = board.widthMm + board.gapMm;
    for (let i = 0; i < outline.length; i++) {
      const p = outline[i]; const q = outline[(i + 1) % outline.length];
      if (Math.abs(p[axis] - q[axis]) >= 1) continue;
      const from = Math.min(p[cross], q[cross]); const to = Math.max(p[cross], q[cross]);
      if (to - from <= 1) continue;
      const mid = (from + to) / 2;
      // The side the deck is on.
      const on = at => spansAt(outline, at, cross).some(sp => mid >= sp.from - 1 && mid <= sp.to + 1);
      const at = on(p[axis] + inset) ? p[axis] + inset : on(p[axis] - inset) ? p[axis] - inset : null;
      if (at != null) frameJoists.push({ at, from, to });
    }
  }
  const framePieces = frameJoists.map(j => j.to - j.from);
  const joistCount = joistPieces.length;
  // Where a joist crosses a bearer: one fixing each.
  const half = bearer.widthMm / 2;
  let crossings = 0;
  const crossed = (from, to, at) => {
    for (const br of F.bearers) {
      if (br.at < from - half || br.at > to + half) continue;
      if (br.spans.some(sp => at >= sp.from - 1 && at <= sp.to + 1)) crossings++;
    }
  };
  for (const j of deck.layout.joists) {
    for (const s of j.spans) crossed(s.from * 1000, s.to * 1000, j.at * 1000);
  }
  for (const j of frameJoists) crossed(j.from, j.to, j.at);

  // ── The cutting list: every piece of each size, joists and bearers
  // together where they're the same timber, cut from whichever mix of its
  // lengths costs least.
  const bySize = new Map();
  const add = (size, pcs, use) => {
    if (!bySize.has(size)) bySize.set(size, { size, pieces: [], uses: new Set() });
    const e = bySize.get(size); e.pieces.push(...pcs); e.uses.add(use);
  };
  add(joist.size, [...joistPieces, ...rimPieces, ...framePieces], 'joists');
  add(bearer.size, F.pieces, 'bearers');
  const timberCut = [...bySize.values()].map(e => {
    const t = timberOf(e.size);
    const cut = cutFromStock(e.pieces, stockOf(t), spec.rules.timberWastePct);
    return { size: e.size, uses: [...e.uses], pieces: e.pieces.length, ...cut };
  });

  // ── Decking screws: so many a board at every joist it crosses, worked out
  // from the board plan; a picture frame board along a joist is screwed down
  // every so far instead.
  const per = board.kind === 'ekodeck' ? 0 : board.screwsPerCrossing;
  const fieldScrews = deck.clipCount * per;
  let frameScrews = 0;
  if (per > 0 && design === 'frame') {
    for (let i = 0; i < outline.length; i++) {
      const p = outline[i]; const q = outline[(i + 1) % outline.length];
      const along = Math.abs(q[axis] - p[axis]); const across = Math.abs(q[cross] - p[cross]);
      const len = Math.hypot(along, across);
      if (len < 1) continue;
      frameScrews += along >= across
        ? (Math.floor(along / joistSpacingMm) + 1) * per
        : (Math.ceil(len / Math.max(50, spec.rules.frameScrewEveryMm)) + 1) * per;
    }
  }

  const maxHeight = Math.max(near, far);
  const warnings = [];
  if (F.tooLow) warnings.push(`At ${Math.min(near, far)}mm the deck is too low for ${board.thicknessMm}mm decking on ${joist.size} joists on ${bearer.label} bearers (${F.stack}mm). Raise it, or build it low with joists straight onto piles.`);
  if (F.tooTall) warnings.push(`Some piles need more than ${lengthsUp[lengthsUp.length - 1]?.mm || 0}mm, the longest set up. Add a longer pile in Presenter Setup, or get the deck engineered.`);
  if (maxHeight > spec.rules.consentOverMm) warnings.push(`More than ${(spec.rules.consentOverMm / 1000).toFixed(1)}m above the ground: this deck will usually need building consent, and its bracing designed to NZS 3604 or by an engineer.`);
  if (maxHeight > spec.rules.barrierOverMm) warnings.push(`More than ${(spec.rules.barrierOverMm / 1000).toFixed(1)}m above the ground: a barrier (balustrade) is needed under the Building Code. It isn't in this take-off.`);

  const pileInfo = F.pileInfo;
  return {
    board, joist, bearer, deck,
    design, boardsAcross,
    areaM2: Math.round((areaOfPoly(outline) / 1e6) * 100) / 100,
    perimeterM: Math.round((perimeterOfPoly(outline) / 1000) * 100) / 100,
    heightNearMm: near, heightFarMm: far, maxHeightMm: maxHeight, stackMm: F.stack,
    embedMm: spec.rules.pileEmbedMm, bracedOverMm: spec.rules.bracedOverMm, pileLabel: spec.pile.label,
    joistSpacingMm,
    joists: { count: joistCount, rims: rimPieces.length, frame: frameJoists.length, maxSpanMm: joist.maxSpanMm },
    bearers: {
      count: F.bearers.length,
      spacingMm: Math.round(lines.length > 1 ? (c1 - c0) / (lines.length - 1) : 0),
      pileSpacingMm: Math.round(F.pileSpacing),
    },
    bearerChoice: {
      picked: bearer.key, auto: cheapest.bearer.key, why,
      options: tried.map(f => ({
        key: f.bearer.key, label: f.bearer.label, fits: !f.tooLow, cost: Math.round(f.cost),
        piles: f.pileInfo.length, pileSpacingMm: Math.round(f.pileSpacing), stackMm: f.stack,
      })),
    },
    timberCut,
    piles: {
      count: pileInfo.length,
      byLength: [...F.byLength.entries()].sort((m, n) => m[0] - n[0]).map(([mm, count]) => ({ mm, count })),
      braced: F.bracedPiles, braces: F.braces,
      spacingMm: Math.round(F.pileSpacing),
      tallestAboveMm: pileInfo.reduce((t, p) => Math.max(t, p.aboveMm), 0),
    },
    // What the boards use, against what's bought: a deck is costed for what
    // goes on it (Kyle, 30/12/2026), and the rest is left over.
    decking: {
      linearMetres: deck.linearMetres,
      exactLengths: Math.round((deck.linearMetres * 1000 / board.lengthMm) * 100) / 100,
      orderLengths: deck.stockLengths,
      // Timber decking is bought in random lengths and priced by the metre;
      // only composite comes in set lengths (Kyle, 2/1/2027). Ordered with
      // the timber over-order on top.
      perMetre: board.kind !== 'ekodeck',
      orderMetres: Math.ceil(deck.linearMetres * (1 + spec.rules.deckingOffcutPct / 100)),
    },
    screws: { perCrossing: per, field: fieldScrews, frame: frameScrews, total: fieldScrews + frameScrews },
    crossings,
    hangers: (joistCount + frameJoists.length) * spec.rules.hangersPerJoist,
    concreteBags: Math.ceil(pileInfo.length * spec.rules.concreteBagsPerPile),
    warnings,
    // For the drawings, in metres like the board plan's own layout.
    frame: {
      axis,
      joistWidthM: joist.widthMm / 1000,
      bearerWidthM: bearer.widthMm / 1000,
      bearerPly: bearer.ply,
      pileSizeM: spec.pile.sizeMm / 1000,
      bearers: F.bearers.map(br => ({ at: br.at / 1000, spans: br.spans.map(s => ({ from: s.from / 1000, to: s.to / 1000 })) })),
      frameJoists: frameJoists.map(j => ({ at: j.at / 1000, from: j.from / 1000, to: j.to / 1000 })),
      piles: pileInfo.map(p => ({ x: p.x / 1000, y: p.y / 1000, aboveMm: p.aboveMm, stockMm: p.stockMm, braced: p.braced })),
    },
  };
}

// ── Pricing ─────────────────────────────────────────────────────────────────

/** The Ekodeck board and clip kit for a colour, matched by name on the Price List. */
export function ekodeckProducts(products, colourKey) {
  const colour = COLOURS.find(c => c.key === colourKey) || COLOURS[0];
  const hay = p => `${p.name} ${p.description || ''}`.toLowerCase();
  return {
    colour,
    board: products.find(p => hay(p).includes('ekodeck') && hay(p).includes(colour.name.toLowerCase())) || null,
    kit: products.find(p => hay(p).includes('quickfix') || hay(p).includes('quick fix')) || null,
  };
}

const r3 = v => Math.round(v * 1000) / 1000;

/**
 * Every line of the deck, with the Price List product behind each.
 *
 * `qty` is what the job uses, and what it's costed and charged for; `order`
 * is what's bought, in whole boxes and lengths (Kyle, 30/12/2026). A box of
 * 500 screws for a deck that uses 1,240 is 2.48 boxes on the job and 3 on the
 * order, with 260 screws left for the next one.
 */
export function priceDeck({ take, spec: stored, products = [], colourKey = null }) {
  if (!take) return null;
  const spec = readDeckSpec(stored);
  const find = id => (id ? products.find(p => p.id === id) || null : null);
  const { deck } = take;
  // The products as set up now, for the board the take-off used.
  const board = { ...take.board, ...(spec.boards.find(b => b.key === take.board.key) || {}) };
  const lines = [];
  const lengthM = (board.lengthMm / 1000).toFixed(1);
  if (board.kind === 'ekodeck') {
    const eko = ekodeckProducts(products, colourKey);
    lines.push({ key: 'boards', label: `Ekodeck ${eko.colour.name}, ${lengthM}m lengths`, qty: take.decking.exactLengths,
      order: take.decking.orderLengths, unit: 'lengths', product: find(board.productId) || eko.board });
    lines.push({ key: 'fixings', label: 'QuickFix clip kits (100lm each)', qty: r3(deck.linearMetres / 100),
      order: deck.kits, unit: 'kits', product: find(board.fixingProductId) || eko.kit });
  } else {
    // By the linear metre, as it's bought and priced (Kyle, 2/1/2027): the
    // Price List price is a metre's. The offcut allowance (15%) is charged
    // too, as the offcuts are used on the job (Kyle, 2/1/2027); the order is
    // that, in whole metres.
    const allowance = 1 + spec.rules.deckingOffcutPct / 100;
    lines.push({ key: 'boards', label: `${board.label} decking, random lengths (linear metres, with ${spec.rules.deckingOffcutPct}% for offcuts)`,
      qty: Math.round(deck.linearMetres * allowance * 100) / 100,
      order: take.decking.orderMetres ?? Math.ceil(deck.linearMetres * allowance), unit: 'm', product: find(board.productId) });
    const screws = take.screws.total;
    if (screws > 0) {
      const pack = board.screwsPerPack > 1 ? board.screwsPerPack : 1;
      const boxes = Math.ceil(screws / pack);
      lines.push({
        key: 'fixings',
        label: pack > 1
          ? `Decking screws: ${screws} (${take.screws.perCrossing} a board at each joist${take.screws.frame ? ', and the frame' : ''}), boxes of ${pack}`
          : `Decking screws (${take.screws.perCrossing} a board at each joist${take.screws.frame ? ', and the frame' : ''})`,
        qty: pack > 1 ? r3(screws / pack) : screws,
        order: boxes, unit: pack > 1 ? 'boxes' : 'screws',
        used: screws, leftover: boxes * pack - screws,
        product: find(board.fixingProductId),
      });
    }
  }
  // Framing timber, by size and length, as cut.
  for (const cut of take.timberCut) {
    const what = cut.uses.join(' and ');
    for (const l of cut.byLength) {
      lines.push({ key: `timber-${cut.size}-${l.mm}`, label: `${cut.size} H3.2 for the ${what}, ${(l.mm / 1000).toFixed(1)}m lengths`,
        qty: l.count, order: l.count, unit: 'lengths', product: find(l.productId) });
    }
    if (!cut.byLength.length && cut.metres) {
      lines.push({ key: `timber-${cut.size}`, label: `${cut.size} H3.2 for the ${what} (metres)`, qty: cut.metres, order: cut.metres, unit: 'm', product: null });
    }
  }
  for (const { mm, count } of take.piles.byLength) {
    const stock = spec.pile.lengths.find(l => l.mm === mm);
    lines.push({ key: `pile-${mm}`, label: mm ? `${spec.pile.label}, ${(mm / 1000).toFixed(1)}m` : `${spec.pile.label}, longer than any set up`, qty: count, product: find(stock?.productId) });
  }
  lines.push({ key: 'concrete', label: spec.components.concrete.label, qty: take.concreteBags, product: find(spec.components.concrete.productId) });
  if (take.piles.braces) lines.push({ key: 'brace', label: `${spec.components.brace.label} (${take.piles.braced} piles over ${spec.rules.bracedOverMm}mm)`, qty: take.piles.braces, product: find(spec.components.brace.productId) });
  if (take.hangers) lines.push({ key: 'hanger', label: spec.components.hanger.label, qty: take.hangers, product: find(spec.components.hanger.productId) });
  const crossFix = take.crossings * spec.rules.fixingsPerCrossing;
  if (crossFix) lines.push({ key: 'joistFixing', label: spec.components.joistFixing.label, qty: crossFix, product: find(spec.components.joistFixing.productId) });
  const pileFix = take.piles.count * spec.rules.fixingsPerPile;
  if (pileFix) lines.push({ key: 'pileFixing', label: spec.components.pileFixing.label, qty: pileFix, product: find(spec.components.pileFixing.productId) });

  const priced = lines.filter(l => l.qty > 0).map(l => ({
    ...l,
    order: l.order ?? l.qty,
    unitPrice: l.product?.unit_price || 0,
    total: Math.round((l.product?.unit_price || 0) * l.qty),
  }));
  const L = spec.labour;
  const cents = v => Math.round((Number(v) || 0) * 100);
  const labour = [
    { label: `Deck build, ${take.areaM2}m²`, quantity: take.areaM2, charge: cents(L.perM2), cost: cents(L.costPerM2) },
    { label: `Piles dug and concreted (${take.piles.count})`, quantity: take.piles.count, charge: cents(L.perPile), cost: cents(L.costPerPile) },
  ];
  const materials = priced.reduce((t, l) => t + l.total, 0);
  const labourTotal = Math.round(labour.reduce((t, l) => t + l.quantity * l.charge, 0));
  return {
    lines: priced,
    labour,
    missing: priced.filter(l => !l.product).map(l => l.label),
    noLabour: labourTotal === 0,
    materials,
    labourTotal,
    exGst: materials + labourTotal,
    incGst: Math.round((materials + labourTotal) * 1.15),
  };
}

/**
 * What's bought against what the job uses, for the lines where they differ:
 * the leftovers, to go to another job.
 */
export function deckOrder(priced) {
  return (priced?.lines || []).filter(l => l.order != null && l.order > l.qty + 1e-9).map(l => ({
    key: l.key,
    name: l.product?.name || l.label,
    used: l.used ?? l.qty,
    order: l.order,
    unit: l.unit || '',
    leftover: l.leftover ?? r3(l.order - l.qty),
  }));
}

/** The product a deck's quote line shows: the decking, or else the dearest part. */
export function deckLineProduct(priced) {
  const withProduct = (priced?.lines || []).filter(l => l.product);
  const boards = withProduct.find(l => l.key === 'boards');
  if (boards) return boards.product;
  return withProduct.reduce((m, l) => (!m || (l.product.unit_price || 0) > (m.unit_price || 0) ? l.product : m), null);
}

/** How the deck reads on the quote. */
export function deckWording({ take, priced, colourName = null }) {
  if (!take) return null;
  const h = take.heightNearMm === take.heightFarMm
    ? `about ${take.heightNearMm}mm`
    : `${take.heightNearMm} to ${take.heightFarMm}mm`;
  const boardName = take.board.kind === 'ekodeck' && colourName ? `${take.board.label} composite (${colourName})` : take.board.label;
  const design = take.design === 'frame' ? ' with a picture frame border' : '';
  const materials = (priced?.lines || []).filter(l => l.product)
    .map(l => (l.unit === 'm' ? `${l.qty}m of ${l.product.name}` : `${l.qty} × ${l.product.name}`));
  const inclusions = [
    `${boardName} decking${design}, ${take.boardsAcross ? 'running across the plan' : 'running up the plan'}`,
    `${take.joist.size} joists at ${take.joistSpacingMm}mm centres on ${take.bearer.label} bearers${take.joists.frame ? ', with an extra joist at each end to fix the picture frame' : ''}`,
    `${take.piles.count} H5 piles concreted in${take.piles.braces ? `, ${take.piles.braces} braces` : ''}`,
    'All fixings, and removing our offcuts',
  ];
  const exclusions = ['Steps, handrails and balustrades unless listed', 'Site clearing, levelling and removal of spoil'];
  if (take.maxHeightMm > 1500) exclusions.push('Building consent and engineering, which this deck is likely to need');
  return {
    main: `Supply and build a ${take.areaM2}m² deck, ${h} above the ground, using the following materials:`,
    materials,
    inclusions,
    exclusions,
  };
}
