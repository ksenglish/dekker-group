import { planDeckShape, spansAt, areaOfPoly, perimeterOfPoly, COLOURS } from './deckPlan';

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
//           joist spans further than its size allows,
//   piles   sit under the bearers, spaced so no bearer spans further than its
//           size allows, and are as long as the deck is high plus the hole.

export const DEFAULT_DECK_SPEC = {
  rules: {
    // Joists at most this far apart, unless the decking asks for closer.
    joistSpacingMm: 450,
    // Piles never further apart than this along a bearer, whatever the bearer
    // could span.
    maxPileSpacingMm: 1800,
    // How far a pile goes into the ground, and the concrete round it.
    pileEmbedMm: 450,
    concreteBagsPerPile: 3,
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
    // Over-order on timber bought by the metre. Timber bought in lengths is
    // cut from those lengths, so it carries its own offcuts.
    timberWastePct: 10,
  },
  // Joist sizes, with how far each may span at 450mm centres.
  joists: [
    { size: '90x45', depthMm: 90, widthMm: 45, maxSpanMm: 1200, stockLengthMm: 4800, productId: null },
    { size: '140x45', depthMm: 140, widthMm: 45, maxSpanMm: 2000, stockLengthMm: 4800, productId: null },
    { size: '190x45', depthMm: 190, widthMm: 45, maxSpanMm: 2700, stockLengthMm: 4800, productId: null },
    { size: '240x45', depthMm: 240, widthMm: 45, maxSpanMm: 3300, stockLengthMm: 4800, productId: null },
  ],
  defaultJoist: '140x45',
  // Bearer sizes, with how far each may span between piles carrying joists
  // that span up to about 2m.
  bearers: [
    { size: '140x70', depthMm: 140, widthMm: 70, maxSpanMm: 1300, stockLengthMm: 4800, productId: null },
    { size: '190x70', depthMm: 190, widthMm: 70, maxSpanMm: 1800, stockLengthMm: 4800, productId: null },
    { size: '240x70', depthMm: 240, widthMm: 70, maxSpanMm: 2200, stockLengthMm: 4800, productId: null },
  ],
  defaultBearer: '190x70',
  // The pile, bought in lengths.
  pile: {
    label: '125x125 H5 pile',
    sizeMm: 125,
    lengths: [
      { mm: 1200, productId: null },
      { mm: 1800, productId: null },
      { mm: 2400, productId: null },
      { mm: 3000, productId: null },
    ],
  },
  components: {
    concrete: { label: 'Concrete (20kg bags)', productId: null },
    brace: { label: 'Pile brace', productId: null },
    hanger: { label: 'Joist hangers', productId: null },
    joistFixing: { label: 'Joist to bearer fixings', productId: null },
    pileFixing: { label: 'Bearer to pile fixings', productId: null },
  },
  // The decking. `kind: 'ekodeck'` is the Ekodeck Designer Series the
  // calculator has always done, priced off the colour picked. The rest are
  // boards bought in a length, screwed down so many screws to a joist.
  boards: [
    { key: 'ekodeck', label: 'Ekodeck composite', sub: 'Designer Series 137 x 23, hidden clips', kind: 'ekodeck',
      widthMm: 137, gapMm: 6, thicknessMm: 23, lengthMm: 5400, joistSpacingMm: 450,
      productId: null, fixingProductId: null, screwsPerCrossing: 0, screwsPerPack: 1 },
    { key: 'pine140', label: 'Pine 140 x 32', sub: 'H3.2 radiata, the everyday deck', kind: 'timber',
      widthMm: 140, gapMm: 4, thicknessMm: 32, lengthMm: 4800, joistSpacingMm: 450,
      productId: null, fixingProductId: null, screwsPerCrossing: 2, screwsPerPack: 500 },
    { key: 'pine90', label: 'Pine 90 x 32', sub: 'H3.2 radiata, narrower boards', kind: 'timber',
      widthMm: 90, gapMm: 4, thicknessMm: 32, lengthMm: 4800, joistSpacingMm: 450,
      productId: null, fixingProductId: null, screwsPerCrossing: 2, screwsPerPack: 500 },
    { key: 'kwila90', label: 'Kwila 90 x 19', sub: 'Hardwood, oiled', kind: 'timber',
      widthMm: 90, gapMm: 4, thicknessMm: 19, lengthMm: 5400, joistSpacingMm: 450,
      productId: null, fixingProductId: null, screwsPerCrossing: 2, screwsPerPack: 500 },
  ],
  // Charged and cost, dollars. Nothing until Kyle sets them, so a deck
  // without labour says so rather than looking cheap.
  labour: { perM2: 0, costPerM2: 0, perPile: 0, costPerPile: 0 },
  // Taking an old deck out, a skip bin for it, and staining or oiling a
  // timber deck (Kyle, 29/12/2026): each its own line on the quote, like the
  // fence's. Dollars; nothing until Kyle sets them.
  demolition: { perM2: 0, costPerM2: 0 },
  // About 0.2m³ of broken-up deck, frame and all, per square metre.
  disposal: {
    wastePerM2: 0.2,
    bins: [
      { id: 'bin3', m3: 3, price: 0, cost: 0, productId: null },
      { id: 'bin6', m3: 6, price: 0, cost: 0, productId: null },
      { id: 'bin9', m3: 9, price: 0, cost: 0, productId: null },
    ],
  },
  painting: { perM2: 0, costPerM2: 0 },
};

const pos = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const nonNeg = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);

function readMember(m, d = {}) {
  return {
    size: String(m?.size || d.size || '').trim(),
    depthMm: pos(m?.depthMm, d.depthMm || 90),
    widthMm: pos(m?.widthMm, d.widthMm || 45),
    maxSpanMm: pos(m?.maxSpanMm, d.maxSpanMm || 1200),
    stockLengthMm: nonNeg(m?.stockLengthMm, d.stockLengthMm ?? 4800),
    productId: m?.productId || null,
  };
}

function readBoard(b, d = {}) {
  return {
    key: String(b?.key || d.key || `board-${Math.random().toString(36).slice(2, 7)}`),
    label: String(b?.label ?? d.label ?? 'Decking'),
    sub: String(b?.sub ?? d.sub ?? ''),
    kind: b?.kind === 'ekodeck' ? 'ekodeck' : (d.kind === 'ekodeck' && !b?.kind ? 'ekodeck' : 'timber'),
    widthMm: pos(b?.widthMm, d.widthMm || 140),
    gapMm: nonNeg(b?.gapMm, d.gapMm ?? 4),
    thicknessMm: pos(b?.thicknessMm, d.thicknessMm || 32),
    lengthMm: pos(b?.lengthMm, d.lengthMm || 4800),
    joistSpacingMm: pos(b?.joistSpacingMm, d.joistSpacingMm || 450),
    productId: b?.productId || null,
    fixingProductId: b?.fixingProductId || null,
    screwsPerCrossing: nonNeg(b?.screwsPerCrossing, d.screwsPerCrossing ?? 2),
    screwsPerPack: pos(b?.screwsPerPack, d.screwsPerPack || 1),
  };
}

const bySize = list => [...list].filter(m => m.size).sort((a, b) => a.depthMm - b.depthMm);

/** The spec as stored, with anything missing filled from the defaults. */
export function readDeckSpec(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const D = DEFAULT_DECK_SPEC;
  const list = (v, d) => (Array.isArray(v) && v.length ? v : d);
  const joists = bySize(list(s.joists, D.joists).map(m => readMember(m, D.joists.find(d => d.size === m?.size))));
  const bearers = bySize(list(s.bearers, D.bearers).map(m => readMember(m, D.bearers.find(d => d.size === m?.size))));
  const lengths = list(s.pile?.lengths, D.pile.lengths)
    .map(l => ({ mm: pos(l?.mm, 0), productId: l?.productId || null })).filter(l => l.mm > 0)
    .sort((a, b) => a.mm - b.mm);
  return {
    rules: Object.fromEntries(Object.entries(D.rules).map(([k, v]) => [k, nonNeg(s.rules?.[k], v)])),
    joists,
    defaultJoist: joists.some(j => j.size === s.defaultJoist) ? s.defaultJoist : (joists.find(j => j.size === D.defaultJoist) || joists[0])?.size,
    bearers,
    defaultBearer: bearers.some(b => b.size === s.defaultBearer) ? s.defaultBearer : (bearers.find(b => b.size === D.defaultBearer) || bearers[0])?.size,
    pile: { label: String(s.pile?.label || D.pile.label), sizeMm: pos(s.pile?.sizeMm, D.pile.sizeMm), lengths },
    components: Object.fromEntries(Object.keys(D.components)
      .map(k => [k, { ...D.components[k], productId: s.components?.[k]?.productId || null }])),
    boards: list(s.boards, D.boards).map(b => readBoard(b, D.boards.find(d => d.key === b?.key))),
    labour: Object.fromEntries(Object.entries(D.labour).map(([k, v]) => [k, nonNeg(s.labour?.[k], v)])),
    demolition: Object.fromEntries(Object.entries(D.demolition).map(([k, v]) => [k, nonNeg(s.demolition?.[k], v)])),
    disposal: {
      wastePerM2: nonNeg(s.disposal?.wastePerM2, D.disposal.wastePerM2),
      bins: (Array.isArray(s.disposal?.bins) ? s.disposal.bins : D.disposal.bins)
        .map((b, i) => ({ id: String(b?.id || `bin${i}`), m3: pos(b?.m3, 0), price: nonNeg(b?.price, 0),
          cost: nonNeg(b?.cost, 0), productId: b?.productId || null }))
        .filter(b => b.m3 > 0).sort((a, b) => a.m3 - b.m3),
    },
    painting: Object.fromEntries(Object.entries(D.painting).map(([k, v]) => [k, nonNeg(s.painting?.[k], v)])),
  };
}

// ── The extras: demolition, a skip bin, staining (Kyle, 29/12/2026) ────────
//
// Each is its own line on the quote, with its own wording, the same as the
// fence calculator's. An extra with no rate set says so (unpriced) and is
// left off the quote rather than going on at nothing.

const r2 = v => Math.round(v * 100) / 100;

export function demolishDeckLine({ m2, spec }) {
  if (!(m2 > 0)) return null;
  const d = readDeckSpec(spec).demolition;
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
export function deckPaintLine({ m2, spec }) {
  if (!(m2 > 0)) return null;
  const p = readDeckSpec(spec).painting;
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
 * Pieces of timber, cut from lengths of `stockMm`. A piece longer than a
 * length is joined over a support, so it's split into equal parts that each
 * fit. First fit, longest first: what anybody does with a pile of offcuts.
 * stockMm 0 means bought by the metre.
 */
export function cutFromStock(piecesMm, stockMm, wastePct = 0) {
  const pieces = piecesMm.filter(p => p > 0);
  const totalMm = pieces.reduce((t, p) => t + p, 0);
  if (!pieces.length) return { lengths: 0, metres: 0, totalMm: 0 };
  if (!(stockMm > 0)) {
    return { lengths: 0, metres: Math.ceil((totalMm / 1000) * (1 + wastePct / 100)), totalMm };
  }
  const parts = [];
  for (const p of pieces) {
    const n = Math.ceil(p / stockMm);
    for (let i = 0; i < n; i++) parts.push(p / n);
  }
  parts.sort((a, b) => b - a);
  const bins = [];
  for (const p of parts) {
    const room = bins.findIndex(left => left >= p - 0.5);
    if (room >= 0) bins[room] -= p; else bins.push(stockMm - p);
  }
  return { lengths: bins.length, metres: Math.round((bins.length * stockMm) / 100) / 10, totalMm };
}

// ── The subframe ────────────────────────────────────────────────────────────

/** Height above ground at a point across the deck, between the two edges. */
function heightAt(c, c0, c1, near, far) {
  if (!(c1 > c0)) return near;
  const t = Math.min(1, Math.max(0, (c - c0) / (c1 - c0)));
  return near + (far - near) * t;
}

/**
 * The deck, drawn and dressed: board layout from deckPlan, then the joists,
 * bearers and piles under it.
 *
 * @param points        the outline, metres
 * @param boardKey      which decking, from spec.boards
 * @param heightNearMm  finished deck height above ground at the top/left edge
 *                      of the plan (usually the house side)
 * @param heightFarMm   the same at the opposite edge; the ground can fall away
 */
export function deckTakeOff({
  points, closed = true, spec: stored, boardKey, design = 'plain', boardsAcross = true,
  heightNearMm = 400, heightFarMm = null, joistSize = null, bearerSize = null,
}) {
  const spec = readDeckSpec(stored);
  const board = spec.boards.find(b => b.key === boardKey) || spec.boards[0];
  if (!board || !closed || !points || points.length < 3) return null;
  const joistSpacingMm = Math.min(spec.rules.joistSpacingMm || 450, board.joistSpacingMm || 450);
  const deck = planDeckShape({
    points, closed, pictureFrame: design === 'frame', boardsAcross,
    ...(board.kind === 'ekodeck' && joistSpacingMm === 450 ? {} : {
      board: { widthMm: board.widthMm, gapMm: board.gapMm, lengthMm: board.lengthMm }, joistSpacingMm,
    }),
  });
  if (!deck) return null;

  const joist = spec.joists.find(j => j.size === (joistSize || spec.defaultJoist)) || spec.joists[0];
  const bearer = spec.bearers.find(b => b.size === (bearerSize || spec.defaultBearer)) || spec.bearers[0];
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

  // ── Bearers: a line under every edge the joists end on, and more between
  // them until no joist spans further than its size allows.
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

  // ── Piles along each bearer.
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

  // ── Pile lengths, at the height of the deck over each one.
  const stack = board.thicknessMm + joist.depthMm + bearer.depthMm;
  const lengths = spec.pile.lengths;
  let tooLow = false; let tooTall = false;
  const pileInfo = piles.map(p => {
    const h = heightAt(p[cross], c0, c1, near, far);
    const aboveMm = Math.round(h - stack);
    if (aboveMm < 0) tooLow = true;
    const needMm = Math.max(0, aboveMm) + spec.rules.pileEmbedMm;
    const stock = lengths.find(l => l.mm >= needMm) || null;
    if (!stock) tooTall = true;
    return { ...p, heightMm: Math.round(h), aboveMm: Math.max(0, aboveMm), needMm, stockMm: stock?.mm || null,
      braced: aboveMm > spec.rules.bracedOverMm };
  });
  const byLength = new Map();
  for (const p of pileInfo) {
    const key = p.stockMm || 0;
    byLength.set(key, (byLength.get(key) || 0) + 1);
  }
  const bracedPiles = pileInfo.filter(p => p.braced).length;
  const braces = bracedPiles ? Math.ceil(bracedPiles * spec.rules.bracesPerBracedPile) : 0;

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
  const joistCount = joistPieces.length;
  // Where a joist crosses a bearer: one fixing each.
  let crossings = 0;
  for (const j of deck.layout.joists) {
    for (const s of j.spans) {
      const from = s.from * 1000; const to = s.to * 1000; const at = j.at * 1000;
      for (const br of bearers) {
        if (br.at < from - half || br.at > to + half) continue;
        if (br.spans.some(sp => at >= sp.from - 1 && at <= sp.to + 1)) crossings++;
      }
    }
  }
  const bearerPieces = bearers.flatMap(br => br.spans.map(s => s.to - s.from));
  const waste = spec.rules.timberWastePct;
  const joistCut = cutFromStock([...joistPieces, ...rimPieces], joist.stockLengthMm, waste);
  const bearerCut = cutFromStock(bearerPieces, bearer.stockLengthMm, waste);

  const maxHeight = Math.max(near, far);
  const warnings = [];
  if (tooLow) warnings.push(`At ${Math.min(near, far)}mm the deck is too low for ${board.thicknessMm}mm decking on ${joist.size} joists on ${bearer.size} bearers (${stack}mm). Raise it, or build it low with joists straight onto piles.`);
  if (tooTall) warnings.push(`Some piles need more than ${lengths[lengths.length - 1]?.mm || 0}mm, the longest set up. Add a longer pile in Presenter Setup, or get the deck engineered.`);
  if (maxHeight > spec.rules.consentOverMm) warnings.push(`More than ${(spec.rules.consentOverMm / 1000).toFixed(1)}m above the ground: this deck will usually need building consent, and its bracing designed to NZS 3604 or by an engineer.`);
  if (maxHeight > spec.rules.barrierOverMm) warnings.push(`More than ${(spec.rules.barrierOverMm / 1000).toFixed(1)}m above the ground: a barrier (balustrade) is needed under the Building Code. It isn't in this take-off.`);

  return {
    board, joist, bearer, deck,
    design, boardsAcross,
    areaM2: Math.round((areaOfPoly(outline) / 1e6) * 100) / 100,
    perimeterM: Math.round((perimeterOfPoly(outline) / 1000) * 100) / 100,
    heightNearMm: near, heightFarMm: far, maxHeightMm: maxHeight, stackMm: stack,
    embedMm: spec.rules.pileEmbedMm, bracedOverMm: spec.rules.bracedOverMm, pileLabel: spec.pile.label,
    joistSpacingMm,
    joists: { count: joistCount, rims: rimPieces.length, ...joistCut },
    bearers: { count: bearers.length, ...bearerCut, spacingMm: Math.round(edges.length ? (c1 - c0) / Math.max(1, lines.length - 1) : 0) },
    piles: {
      count: pileInfo.length,
      byLength: [...byLength.entries()].sort((m, n) => m[0] - n[0]).map(([mm, count]) => ({ mm, count })),
      braced: bracedPiles, braces,
      spacingMm: Math.round(pileSpacing),
      tallestAboveMm: pileInfo.reduce((t, p) => Math.max(t, p.aboveMm), 0),
    },
    crossings,
    hangers: joistCount * spec.rules.hangersPerJoist,
    concreteBags: Math.ceil(pileInfo.length * spec.rules.concreteBagsPerPile),
    warnings,
    // For the drawings, in metres like the board plan's own layout.
    frame: {
      axis,
      bearerWidthM: bearer.widthMm / 1000,
      pileSizeM: spec.pile.sizeMm / 1000,
      bearers: bearers.map(br => ({ at: br.at / 1000, spans: br.spans.map(s => ({ from: s.from / 1000, to: s.to / 1000 })) })),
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

/** Every line of the deck, with the Price List product behind each. */
export function priceDeck({ take, spec: stored, products = [], colourKey = null }) {
  if (!take) return null;
  const spec = readDeckSpec(stored);
  const find = id => (id ? products.find(p => p.id === id) || null : null);
  const { deck } = take;
  // The products as set up now, for the board and sizes the take-off used.
  const board = { ...take.board, ...(spec.boards.find(b => b.key === take.board.key) || {}) };
  const joistP = spec.joists.find(j => j.size === take.joist.size) || take.joist;
  const bearerP = spec.bearers.find(b => b.size === take.bearer.size) || take.bearer;
  const lines = [];
  if (board.kind === 'ekodeck') {
    const eko = ekodeckProducts(products, colourKey);
    lines.push({ key: 'boards', label: `Ekodeck ${eko.colour.name}, ${(board.lengthMm / 1000).toFixed(1)}m lengths`, qty: deck.stockLengths, product: find(board.productId) || eko.board });
    lines.push({ key: 'fixings', label: 'QuickFix clip kits (100lm each)', qty: deck.kits, product: find(board.fixingProductId) || eko.kit });
  } else {
    lines.push({ key: 'boards', label: `${board.label} decking, ${(board.lengthMm / 1000).toFixed(1)}m lengths`, qty: deck.stockLengths, product: find(board.productId) });
    const screws = deck.clipCount * board.screwsPerCrossing;
    if (screws > 0) {
      lines.push({ key: 'fixings', label: `Decking screws (${screws}, ${board.screwsPerCrossing} a joist)`, qty: Math.ceil(screws / board.screwsPerPack), product: find(board.fixingProductId) });
    }
  }
  const joistQty = take.joist.stockLengthMm > 0 ? take.joists.lengths : take.joists.metres;
  const joistUnit = take.joist.stockLengthMm > 0 ? `${(take.joist.stockLengthMm / 1000).toFixed(1)}m lengths` : 'metres';
  lines.push({ key: 'joists', label: `Joists ${take.joist.size} at ${take.joistSpacingMm}mm centres (${joistUnit})`, qty: joistQty, product: find(joistP.productId) });
  const bearerQty = take.bearer.stockLengthMm > 0 ? take.bearers.lengths : take.bearers.metres;
  const bearerUnit = take.bearer.stockLengthMm > 0 ? `${(take.bearer.stockLengthMm / 1000).toFixed(1)}m lengths` : 'metres';
  lines.push({ key: 'bearers', label: `Bearers ${take.bearer.size} (${bearerUnit})`, qty: bearerQty, product: find(bearerP.productId) });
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
    ...l, unitPrice: l.product?.unit_price || 0, total: (l.product?.unit_price || 0) * l.qty,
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

/** How the deck reads on the quote. */
export function deckWording({ take, priced, colourName = null }) {
  if (!take) return null;
  const h = take.heightNearMm === take.heightFarMm
    ? `about ${take.heightNearMm}mm`
    : `${take.heightNearMm} to ${take.heightFarMm}mm`;
  const boardName = take.board.kind === 'ekodeck' && colourName ? `Ekodeck composite (${colourName})` : take.board.label;
  const design = take.design === 'frame' ? ' with a picture frame border' : '';
  const materials = (priced?.lines || []).filter(l => l.product).map(l => `${l.qty} × ${l.product.name}`);
  const inclusions = [
    `${boardName} decking${design}, ${take.boardsAcross ? 'running across the plan' : 'running up the plan'}`,
    `${take.joist.size} joists at ${take.joistSpacingMm}mm centres on ${take.bearer.size} bearers`,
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
