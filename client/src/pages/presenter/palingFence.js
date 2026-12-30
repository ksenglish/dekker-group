import { takeOff as urbanTakeOff, buildCatalogue, suggestPost } from './urbanFence.js';

// Taking off a timber paling fence.
//
// The way we build them: 100 x 100 posts concreted 600mm into the ground, no
// more than two metres apart, 100 x 50 rails between them, 150 x 25 palings
// on the face, and a 65 x 35 cap on top if it is asked for.
//
// None of those figures are written down in here as law. They are the
// defaults below, and the real ones live in Presenter Setup — because post
// spacing, rail counts and what a paling covers are decisions the business
// makes, they change, and a number buried in a file is one nobody can change
// when it does. What is in here is the arithmetic those numbers feed.

// How it is built, until somebody says otherwise in Presenter Setup.
//
// The heights are the four we offer. Each carries its own rail count and its
// own post and paling, because those come off the Price List as whole
// products at a length — a 2.4m post and a 1.8m paling are different line
// items, not a length typed into a quote.
export const DEFAULT_SPEC = {
  rules: {
    // No more than this between posts. A bay is whatever is left over when a
    // run is divided up, so the real spacing is always this or less.
    maxSpacingMm: 2000,
    // How far a post goes in the ground. Not part of the fence you can see,
    // but it is what decides which post to buy.
    embedmentMm: 600,
    // Bags of concrete per post.
    bagsPerPost: 2,
    // What one paling covers. 150 is butting them up against each other; set
    // it lower to overlap and higher to leave a gap between them.
    palingCoverMm: 150,
    // Rails and cap are cut from stock lengths. The whole fence's worth is
    // added up and divided by this, which over-orders slightly on purpose —
    // a fence one rail short stops a crew for a day.
    railLengthMm: 4800,
    capLengthMm: 4800,
    // The paling itself (Kyle, 28/12/2026): 150 wide. What one covers comes
    // from the gap asked for: butted, a 25mm gap, or overlapped 50mm.
    palingWidthMm: 150,
    // Galvanised 65mm nails: two per paling at every rail.
    nailsPerPalingPerRail: 2,
    // Alternating panels: each rail end fixed with two 100mm galvanised skew
    // screws.
    screwsPerRailEnd: 2,
    // Standard fence: the post top stops this far below the palings.
    postCutBelowMm: 35,

    // Battens and slats, in place of palings (Kyle, 30/12/2026). A batten
    // fence is the paling fence with 50 x 50 battens on the rails; a slat
    // fence has 90 x 19 slats laid across the posts, posts at 1m centres
    // and no rails. The gaps between them are the ones the calculator
    // offers. Fixings: 65mm galv nails or 65mm stainless screws, so many
    // per batten at every rail, or per slat at every post.
    battenWidthMm: 50,
    battenDepthMm: 50,
    battenGapsMm: [10, 25, 50],
    fixingsPerBattenPerRail: 2,
    slatWidthMm: 90,
    slatDepthMm: 19,
    slatGapsMm: [10, 25, 50],
    slatMaxSpacingMm: 1000,
    slatLengthMm: 4800,
    fixingsPerSlatPerPost: 2,
  },
  // mediaProductId: the style's pictures (Kyle, 26/12/2026), a product kept
  // for them alone whose image is a real install photo (the quote line's
  // thumbnail) and whose brochure is the technical drawing.
  heights: [
    // altPostProductId: the 100 x 75 post an alternating fence is built on.
    // battenProductId: the batten at this height (it stands up like a
    // paling). battenMediaProductId / slatMediaProductId: the batten and
    // slat fences' own install photos.
    { mm: 1200, rails: 2, postProductId: null, altPostProductId: null, palingProductId: null, mediaProductId: null, battenProductId: null, battenMediaProductId: null, slatMediaProductId: null },
    { mm: 1500, rails: 2, postProductId: null, altPostProductId: null, palingProductId: null, mediaProductId: null, battenProductId: null, battenMediaProductId: null, slatMediaProductId: null },
    { mm: 1800, rails: 3, postProductId: null, altPostProductId: null, palingProductId: null, mediaProductId: null, battenProductId: null, battenMediaProductId: null, slatMediaProductId: null },
    { mm: 2000, rails: 3, postProductId: null, altPostProductId: null, palingProductId: null, mediaProductId: null, battenProductId: null, battenMediaProductId: null, slatMediaProductId: null },
  ],
  // cap is the 65 x 35 grooved cap; capFlat the 100 x 50 one (left unpicked,
  // the rail's 100 x 50 is used). Nails and screws can be bought in packs:
  // perPack is how many come in one of the product picked.
  components: {
    rail: { productId: null },
    cap: { productId: null },
    capFlat: { productId: null },
    concrete: { productId: null },
    nail: { productId: null, perPack: 1 },
    screw: { productId: null, perPack: 1 },
    // 65mm stainless screws for battens and slats, and the 90 x 19 slat
    // (bought at slatLengthMm, laid across the posts).
    stainlessScrew: { productId: null, perPack: 1 },
    slat: { productId: null },
  },
  // Put up at whatever the business charges. Left at nothing rather than a
  // made-up rate, because a made-up rate is a quote nobody checked.
  //
  // What it costs us is kept apart from what we charge, because margin is
  // the difference between them and one number cannot be both. Left at
  // nothing, the cost is taken to be the charge — a proposal that shows no
  // margin on labour is wrong in the safe direction, where one that shows all
  // of it is how a job gets quoted at a loss.
  //
  // A timber fence's labour comes in three parts (Kyle, 30/12/2026), so two
  // rails price differently from three and a slat fence, with more posts and
  // no rails, prices as what it is:
  //   perPost       each post: digging, bracing and concreting
  //   railFace      a metre of rail fixed to the face of the posts
  //   railBetween   a metre of rail cut and fitted between the posts
  //                 (alternating bays); blank is railFace × betweenFactor
  //   paling/batten/slat   a metre of fence clad, by what it is clad in;
  //                 battenScrewed / slatScrewed blank is the nailed rate ×
  //                 screwFactor (screwing them on takes three times as long)
  // perMetre is what there was before the split, anything else by the
  // metre; with the split rates in it wants setting to nothing.
  labour: {
    perMetre: 0, perPost: 0, costPerMetre: 0, costPerPost: 0,
    railFace: 0, railFaceCost: 0, railBetween: null, railBetweenCost: null, betweenFactor: 2,
    paling: 0, palingCost: 0,
    batten: 0, battenCost: 0, battenScrewed: null, battenScrewedCost: null,
    slat: 0, slatCost: 0, slatScrewed: null, slatScrewedCost: null,
    screwFactor: 3,
  },
  // The gates that can hang in a gateway (Kyle, 26/12/2026), picked range ›
  // brand › model the way a heat pump is. Each has its own kit here, not on
  // the Price List: the parts (the gate itself, hinges, latch, drop bolt...)
  // and the hours to hang it. heightMm null: any height. Starts with the
  // timber ones we build; more (aluminium by brand and height) are added in
  // Presenter Setup.
  gates: [
    { id: 'timber-single-900', range: 'Timber paling', brand: 'Dekker built', model: 'Single pedestrian gate', heightMm: null, widthMm: 900, parts: [], labourHours: 0 },
    { id: 'timber-single-1200', range: 'Timber paling', brand: 'Dekker built', model: 'Wide single gate', heightMm: null, widthMm: 1200, parts: [], labourHours: 0 },
    { id: 'timber-double-3000', range: 'Timber paling', brand: 'Dekker built', model: 'Double driveway gates', heightMm: null, widthMm: 3000, parts: [], labourHours: 0 },
  ],
  // Hanging a gate, by the hour. The same rule as the fence: what it costs
  // us apart from what we charge, and nothing made up.
  gateLabour: { perHour: 0, costPerHour: 0 },

  // The other fence styles (Kyle, 27/12/2026): the Fence calculator asks the
  // style first. Each is counted the way the Urban Group calculator counts
  // panels and posts (urbanFence.js takeOff, bays of bayWidthMm), and priced
  // off the parts picked for it here, like the paling fence. A part is so
  // many of a Price List product per bay, per post, per metre of fence or per
  // gateway; heightMm null means every height. Nothing is picked to start
  // with, and nothing is priced until it is.
  styles: {
    aluminium: {
      label: 'Aluminium', sub: 'Slat or picket panels between posts', bayWidthMm: 2400,
      heights: [{ mm: 1200, mediaProductId: null }, { mm: 1500, mediaProductId: null }, { mm: 1800, mediaProductId: null }],
      parts: [], labour: { perMetre: 0, perPost: 0, costPerMetre: 0, costPerPost: 0 },
    },
    chain_link: {
      label: 'Chain link', sub: 'Mesh on a top rail, posts at wide spacings', bayWidthMm: 3000,
      heights: [{ mm: 1200, mediaProductId: null }, { mm: 1500, mediaProductId: null }, { mm: 1800, mediaProductId: null }],
      parts: [], labour: { perMetre: 0, perPost: 0, costPerMetre: 0, costPerPost: 0 },
    },
    composite: {
      label: 'Composite', sub: 'Composite boards slotted between posts', bayWidthMm: 1800,
      heights: [{ mm: 1200, mediaProductId: null }, { mm: 1500, mediaProductId: null }, { mm: 1800, mediaProductId: null }],
      parts: [], labour: { perMetre: 0, perPost: 0, costPerMetre: 0, costPerPost: 0 },
    },
  },

  // Taking the old fence out (Kyle, 27/12/2026), by the linear metre.
  // productId (Kyle, 30/12/2026): a Price List product instead, whose price,
  // cost and picture the quote line takes, the way a skip bin's does.
  demolition: { perMetre: 0, costPerMetre: 0, productId: null },
  // Getting rid of it: a skip bin sized off the old fence. wastePerM2 is how
  // many cubic metres of waste a square metre of fence face makes once it is
  // broken up; the smallest bin that holds it is offered. Sizes are a start
  // and the prices are left at nothing for the business to fill in.
  disposal: {
    wastePerM2: 0.1,
    bins: [
      { id: 'bin-2', m3: 2, price: 0, cost: 0, productId: null },
      { id: 'bin-3', m3: 3, price: 0, cost: 0, productId: null },
      { id: 'bin-4.5', m3: 4.5, price: 0, cost: 0, productId: null },
      { id: 'bin-6', m3: 6, price: 0, cost: 0, productId: null },
      { id: 'bin-9', m3: 9, price: 0, cost: 0, productId: null },
    ],
  },
  // Painting or staining a timber fence, by the square metre of fence face.
  painting: { perM2: 0, costPerM2: 0, productId: null },
};

export const STYLE_KEYS = ['aluminium', 'chain_link', 'composite'];
const PER = ['bay', 'post', 'metre', 'gateway'];
const num = (v, d = 0) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);

/** A style's part as stored, tidied. */
export function readPart(p) {
  return {
    productId: p?.productId || null,
    qty: Number(p?.qty) > 0 ? Number(p.qty) : 1,
    per: PER.includes(p?.per) ? p.per : 'bay',
    heightMm: Number(p?.heightMm) > 0 ? Number(p.heightMm) : null,
  };
}

function readStyle(key, stored) {
  const d = DEFAULT_SPEC.styles[key];
  const st = stored && typeof stored === 'object' ? stored : {};
  const heights = Array.isArray(st.heights) && st.heights.length ? st.heights : d.heights;
  return {
    key,
    label: String(st.label || d.label),
    sub: String(st.sub ?? d.sub),
    bayWidthMm: Number(st.bayWidthMm) > 0 ? Number(st.bayWidthMm) : d.bayWidthMm,
    heights: heights.map(h => ({ mm: Number(h.mm), mediaProductId: h.mediaProductId || null }))
      .filter(h => h.mm > 0).sort((a, b) => a.mm - b.mm),
    parts: (Array.isArray(st.parts) ? st.parts : []).map(readPart),
    labour: { ...d.labour, ...(st.labour || {}) },
  };
}

function readBins(bins) {
  const list = Array.isArray(bins) && bins.length ? bins : DEFAULT_SPEC.disposal.bins;
  return list.map((b, i) => ({
    id: b?.id || `bin-${num(b?.m3) || i}`,
    m3: num(b?.m3), price: num(b?.price), cost: num(b?.cost), productId: b?.productId || null,
  })).filter(b => b.m3 > 0).sort((a, b) => a.m3 - b.m3);
}

const gateId = () => `gate-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
/** A gate model as stored, tidied. */
export function readGate(g) {
  return {
    id: g?.id || gateId(),
    range: String(g?.range || '').trim(),
    brand: String(g?.brand || '').trim(),
    model: String(g?.model || '').trim(),
    heightMm: Number(g?.heightMm) > 0 ? Number(g.heightMm) : null,
    widthMm: Number(g?.widthMm) > 0 ? Number(g.widthMm) : null,
    parts: (Array.isArray(g?.parts) ? g.parts : [])
      .map(p => ({ productId: p?.productId || null, qty: Number(p?.qty) > 0 ? Number(p.qty) : 1 })),
    labourHours: Number(g?.labourHours) > 0 ? Number(g.labourHours) : 0,
  };
}
export const newGate = () => readGate({ range: 'Aluminium', brand: '', model: '' });

// The gaps offered between battens or slats: whole millimetres, smallest
// first, none twice. An empty list is the defaults back.
const readGaps = (v, d) => {
  const list = [...new Set((Array.isArray(v) ? v : []).map(Number).filter(n => Number.isFinite(n) && n >= 0).map(Math.round))]
    .sort((a, b) => a - b);
  return list.length ? list : d;
};
function readRules(stored) {
  const r = { ...DEFAULT_SPEC.rules, ...(stored || {}) };
  r.battenGapsMm = readGaps(r.battenGapsMm, DEFAULT_SPEC.rules.battenGapsMm);
  r.slatGapsMm = readGaps(r.slatGapsMm, DEFAULT_SPEC.rules.slatGapsMm);
  for (const k of ['battenWidthMm', 'battenDepthMm', 'slatWidthMm', 'slatDepthMm', 'slatMaxSpacingMm', 'slatLengthMm']) {
    if (!(Number(r[k]) > 0)) r[k] = DEFAULT_SPEC.rules[k];
  }
  return r;
}

/** The spec as stored, with anything missing filled from the defaults. */
export function readSpec(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const heights = Array.isArray(s.heights) && s.heights.length ? s.heights : DEFAULT_SPEC.heights;
  return {
    rules: readRules(s.rules),
    heights: heights
      .map(h => ({ ...DEFAULT_SPEC.heights.find(d => d.mm === h.mm), ...h }))
      .filter(h => h.mm > 0)
      .sort((a, b) => a.mm - b.mm),
    components: Object.fromEntries(Object.keys(DEFAULT_SPEC.components)
      .map(k => [k, { ...DEFAULT_SPEC.components[k], ...(s.components?.[k] || {}) }])),
    labour: { ...DEFAULT_SPEC.labour, ...(s.labour || {}) },
    gates: (Array.isArray(s.gates) ? s.gates : DEFAULT_SPEC.gates).map(readGate),
    gateLabour: { ...DEFAULT_SPEC.gateLabour, ...(s.gateLabour || {}) },
    styles: Object.fromEntries(STYLE_KEYS.map(k => [k, readStyle(k, s.styles?.[k])])),
    demolition: { ...DEFAULT_SPEC.demolition, ...(s.demolition || {}) },
    disposal: {
      wastePerM2: Number(s.disposal?.wastePerM2) > 0 ? Number(s.disposal.wastePerM2) : DEFAULT_SPEC.disposal.wastePerM2,
      bins: readBins(s.disposal?.bins),
    },
    painting: { ...DEFAULT_SPEC.painting, ...(s.painting || {}) },
  };
}

/** The gates that fit a fence this high: range › brand › model. */
export function gatesFor(spec, heightMm) {
  return readSpec(spec).gates.filter(g => g.model && (!g.heightMm || g.heightMm === Number(heightMm)));
}

const words = n => ['', 'one', 'two', 'three'][n] || String(n);
const sideOf = { left: 'left', right: 'right' };
const swingOf = { in: 'inward, into the property', out: 'outward, towards the street' };

/** A gate's name on the quote. */
export const gateName = (gate, widthMm) =>
  `Gate: ${[gate.brand && gate.brand !== 'Dekker built' ? gate.brand : '', gate.model].filter(Boolean).join(' ')}${
    widthMm ? `, ${(widthMm / 1000).toFixed(2)}m` : ''}`;

/**
 * What one gate comes to: its kit off the Price List and the hours to hang
 * it. pick is { hinge: 'left'|'right', swing: 'in'|'out' }.
 */
export function priceGate({ gate, spec, products }) {
  const s = readSpec(spec);
  const find = id => (id ? products.find(p => p.id === id) : null);
  const lines = gate.parts.map((part, i) => {
    const product = find(part.productId);
    return {
      key: `gate-part-${i}`, label: product?.name || 'A part not picked yet', qty: part.qty, product,
      unitPrice: product?.unit_price || 0, total: (product?.unit_price || 0) * part.qty,
    };
  });
  const rate = Math.round((s.gateLabour.perHour || 0) * 100);
  const labour = gate.labourHours > 0 && rate > 0 ? [{
    label: 'Hang the gate', quantity: gate.labourHours,
    charge: rate, cost: Math.round((s.gateLabour.costPerHour || 0) * 100),
  }] : [];
  const materials = lines.reduce((t, l) => t + l.total, 0);
  const lab = labour.reduce((t, l) => t + l.charge * l.quantity, 0);
  return {
    lines, labour,
    missing: lines.filter(l => !l.product).map(l => l.label),
    exGst: Math.round(materials + lab),
    incGst: Math.round((materials + lab) * 1.15),
  };
}

/** How a gate reads on the quote: the hinge side and the swing spelled out. */
export function gateWording({ gate, pick, widthMm, heightMm, lines = [] }) {
  const width = widthMm ? `${(widthMm / 1000).toFixed(2)}m wide` : '';
  const high = heightMm ? `${(heightMm / 1000).toFixed(1)}m high` : '';
  const size = [width, high].filter(Boolean).join(', ');
  const inclusions = [];
  if (pick?.hinge) inclusions.push(`Hinged on the ${sideOf[pick.hinge]}-hand side, as seen from the street`);
  if (pick?.swing) inclusions.push(`Opens ${swingOf[pick.swing]}`);
  for (const l of lines) {
    const text = String(l.product?.quote_description || '').trim();
    if (text && !inclusions.includes(text)) inclusions.push(text);
  }
  return {
    main: `Supply and hang a ${[gate.brand && gate.brand !== 'Dekker built' ? gate.brand : '', gate.model].filter(Boolean).join(' ').toLowerCase() || 'gate'}${size ? ` (${size})` : ''} in the fence gateway.`,
    inclusions,
    exclusions: [],
  };
}

// ── Caps, gaps and the alternating fence (Kyle, 28/12/2026) ────────────────

export const CAP_KINDS = ['none', 'grooved', 'flat'];
export const GAP_KINDS = ['butted', 'gap25', 'overlap'];
// The 65 x 35 grooved cap, with the palings 10mm into its groove.
export const GROOVED_CAP = { widthMm: 65, depthMm: 35, grooveMm: 10 };
export const FLAT_CAP = { widthMm: 100, depthMm: 50 };
// Posts: 100 x 100 for the standard fence; 100 x 75 for alternating panels,
// 75 along the fence, 100 across it so the rails sit flush with its faces.
export const STD_POST = { faceMm: 100, depthMm: 100 };
export const ALT_POST = { faceMm: 75, depthMm: 100 };
export const RAIL = { mm: [100, 50] };

/** What one paling covers for the gap asked for. No gap given: the rule as set. */
export function coverFor(gap, rules) {
  const w = Number(rules.palingWidthMm) > 0 ? Number(rules.palingWidthMm) : 150;
  if (gap === 'butted') return w;
  if (gap === 'gap25') return w + 25;
  if (gap === 'overlap') return w - 50;
  return rules.palingCoverMm;
}

/**
 * Where the top of everything sits. Standard: the post stops 35 below the
 * palings; with the grooved cap the palings go 10 into its groove, so an
 * 1800 fence tops out at 1825. With the 100 x 50 cap the posts (and, on an
 * alternating fence, the top rail) come up flush with the palings and the
 * cap sits on all of them: 1850.
 */
// A slat fence's slats are fixed to the posts, so its posts come up to the
// top slat.
export function fenceLevels({ heightMm, cap = 'none', layout = 'standard', rules = DEFAULT_SPEC.rules, cladding = 'paling' }) {
  const h = Number(heightMm) || 0;
  const below = Number(rules.postCutBelowMm) >= 0 ? Number(rules.postCutBelowMm) : 35;
  if (layout === 'alternating' || cap === 'flat') return { topMm: h + FLAT_CAP.depthMm, postTopMm: h, palingTopMm: h };
  if (cladding === 'slat') return { topMm: h, postTopMm: h, palingTopMm: h };
  if (cap === 'grooved') return { topMm: h + GROOVED_CAP.depthMm - GROOVED_CAP.grooveMm, postTopMm: h - below, palingTopMm: h };
  return { topMm: h, postTopMm: h - below, palingTopMm: h };
}

const CAP_WORDS = { none: 'no top cap', grooved: '65x35 grooved cap', flat: '100x50 top cap' };
export const CLADDINGS = ['paling', 'batten', 'slat'];
export const CLADDING_WORDS = { paling: 'paling', batten: 'batten', slat: 'slat' };
export const FIXING_WORDS = { nails: '65mm galv nails', screws: '65mm stainless screws' };
/** "Alternating timber paling fence - 1800 high - 100x50 top cap", "Timber batten fence - 1800 high - 25mm gaps - no top cap". */
export function fenceTitle({ layout = 'standard', heightMm, cap = 'none', cladding = 'paling', gapMm = null }) {
  const alt = layout === 'alternating' && cladding === 'paling';
  const gap = cladding !== 'paling' && gapMm != null ? ` - ${gapMm}mm gaps` : '';
  return `${alt ? 'Alternating timber' : 'Timber'} ${CLADDING_WORDS[cladding] || 'paling'} fence - ${heightMm} high${gap} - ${CAP_WORDS[alt ? 'flat' : cap] || CAP_WORDS.none}`;
}

/** The gaps offered for battens or slats, from Presenter Setup. */
export function claddingGaps(spec, cladding) {
  const r = readSpec(spec).rules;
  return cladding === 'slat' ? r.slatGapsMm : cladding === 'batten' ? r.battenGapsMm : [];
}

/** How many of a width with a gap between fit across a length: n of them and n - 1 gaps. */
const across = (lengthMm, widthMm, gapMm) => (lengthMm > 0 ? Math.ceil((lengthMm + gapMm) / (widthMm + gapMm) - 1e-9) : 0);

/**
 * The take-off.
 *
 * `runs` are the straight lengths in metres, the same ones the drawing tool
 * produces. Corners are what happens between them, which is why they are not
 * counted separately.
 *
 * Openings are a gateway left in the fence: the palings and rails come out of
 * the run and a post goes each side. What hangs in it is somebody else's line
 * on the quote — a gate is a different thing to build and is not guessed at
 * here.
 */
export function takeOff({
  runs, heightMm, spec, topCap = false, openings = 0, openingWidthMm = 0,
  cap = null, layout = 'standard', gap = null,
  // Battens or slats in place of palings, the gap between them, what they
  // are fixed with, and how the rails go on (Kyle, 30/12/2026).
  cladding = 'paling', cladGap = null, fixing = 'nails', railFix = null,
}) {
  const s = readSpec(spec);
  const height = s.heights.find(h => h.mm === Number(heightMm)) || s.heights[0];
  const lengths = (runs || []).map(Number).filter(n => Number.isFinite(n) && n > 0);
  if (!lengths.length || !height) return null;

  const clad = CLADDINGS.includes(cladding) ? cladding : 'paling';
  const paling = clad === 'paling';
  const slat = clad === 'slat';
  // Alternating bays are a paling fence's.
  const alternating = paling && layout === 'alternating';
  // The cap (Kyle, 28/12/2026): none, the 65 x 35 grooved cap, or a 100 x 50
  // on top. topCap true is the grooved one, as it was. Alternating panels
  // always have the 100 x 50. The groove takes a paling, not a batten or a
  // slat, so they get the 100 x 50 instead.
  let capKind = alternating ? 'flat' : (CAP_KINDS.includes(cap) ? cap : (topCap ? 'grooved' : 'none'));
  if (!paling && capKind === 'grooved') capKind = 'flat';
  // Overlapping can't go under a cap: butted or a gap only.
  const gapKind = paling && GAP_KINDS.includes(gap) ? (gap === 'overlap' && capKind !== 'none' ? 'butted' : gap) : null;
  const gaps = slat ? s.rules.slatGapsMm : s.rules.battenGapsMm;
  const gapMm = paling ? null : (Number.isFinite(Number(cladGap)) && cladGap !== null && cladGap !== '' ? Number(cladGap) : gaps[0]);
  const fix = fixing === 'screws' ? 'screws' : 'nails';
  // Rails cut and fitted between the posts, or fixed to their face. An
  // alternating fence is built between; a slat fence has no rails.
  const railsHigh = slat ? 0 : height.rails;
  const railMode = slat ? null : (alternating || railFix === 'between' ? 'between' : 'face');

  const { embedmentMm, bagsPerPost, railLengthMm, capLengthMm } = s.rules;
  const maxSpacingMm = slat ? s.rules.slatMaxSpacingMm : s.rules.maxSpacingMm;
  const palingCoverMm = paling ? coverFor(gapKind, s.rules) : 0;
  const battenW = s.rules.battenWidthMm;
  const slatW = s.rules.slatWidthMm;
  if (!(maxSpacingMm > 0) || (paling && !(palingCoverMm > 0))) return null;

  const totalMm = lengths.reduce((t, m) => t + m * 1000, 0);
  const openingMm = Math.max(0, openings) * Math.max(0, openingWidthMm);

  // The openings come out of the longest run, because that is the one with
  // room for them, and the plan shows where that was assumed to be.
  const order = lengths.map((m, i) => i).sort((a, b) => lengths[b] - lengths[a]);
  const runMm = lengths.map(m => m * 1000);
  let owing = openingMm;
  const openingRuns = [];
  for (const i of order) {
    if (owing <= 0) break;
    const off = Math.min(owing, runMm[i]);
    runMm[i] -= off;
    owing -= off;
    openingRuns.push(i);
  }
  const fenceMm = runMm.reduce((t, mm) => t + Math.max(0, mm), 0);

  // Bays per run, each no wider than the maximum. A 7m run is four bays of
  // 1.75m, not three of 2m and a bit over.
  const baysPerRun = runMm.map(mm => Math.ceil(Math.max(0, mm) / maxSpacingMm));
  const bays = baysPerRun.reduce((t, n) => t + n, 0);

  const runCount = lengths.length;
  const corners = Math.max(0, runCount - 1);
  // Every bay needs a post each side and neighbours share, so the fence has
  // one more post than it has bays. A corner is already one of those, because
  // the bays either side of it share it.
  //
  // A gateway adds one post, not two. There are two posts at the opening, but
  // the fence running up to it already had one of them — break a continuous
  // line in two and you go from one post to two, which is one more.
  const extraForOpenings = Math.max(0, openings);
  const posts = bays + 1 + extraForOpenings;

  // Which post to buy: long enough to stand the fence up and go in the
  // ground. The product itself is picked in Presenter Setup, because a 2.4m
  // post is a line on the Price List and not a length typed into a quote.
  const levels = fenceLevels({ heightMm: height.mm, cap: capKind, layout: alternating ? 'alternating' : 'standard', rules: s.rules, cladding: clad });
  const postLengthMm = Math.max(height.mm, levels.postTopMm) + embedmentMm;

  // Palings cover the fence face, run by run, because a run starts and ends
  // on a post and a part paling is still a paling bought whole. Alternating
  // panels go bay by bay, each bay's palings running on over the posts at
  // both ends (Kyle, 28/12/2026), so no post shows from either side.
  const postFace = alternating ? ALT_POST.faceMm : 0;
  const palingsPerRun = runMm.map((mm, i) => {
    if (!paling || !(mm > 0)) return 0;
    if (!alternating) return Math.ceil(mm / palingCoverMm);
    const n = baysPerRun[i];
    return n * Math.ceil((mm / n + postFace) / palingCoverMm - 1e-9);
  });
  const palings = palingsPerRun.reduce((t, n) => t + n, 0);

  // Battens stand up like palings, run by run: n battens and n - 1 gaps.
  const battensPerRun = runMm.map(mm => (clad === 'batten' ? across(Math.max(0, mm), battenW, gapMm) : 0));
  const battens = battensPerRun.reduce((t, n) => t + n, 0);
  // Slats are laid across the posts, one row above another up to the
  // height, and cut from stock lengths like the rails.
  const slatRows = slat ? across(height.mm, slatW, gapMm) : 0;
  const slatLm = slat ? (fenceMm / 1000) * slatRows : 0;
  const slats = slat && s.rules.slatLengthMm > 0 ? Math.ceil(slatLm / (s.rules.slatLengthMm / 1000) - 1e-9) : 0;

  // Rails. Fixed to the face, long lengths run on over the posts, so the
  // fence's worth of rail is divided by the length they come in. Cut between
  // the posts, every bay has its own pieces, and a length gives as many as
  // fit in it.
  const railLm = (fenceMm / 1000) * railsHigh;
  let rails = 0;
  if (railsHigh > 0 && railLengthMm > 0) {
    if (railMode === 'face') {
      rails = Math.ceil(railLm / (railLengthMm / 1000));
    } else {
      const between = alternating ? ALT_POST.faceMm : STD_POST.faceMm;
      rails = runMm.reduce((t, mm, i) => {
        const n = baysPerRun[i];
        if (!(mm > 0) || !n) return t;
        const piece = Math.max(1, mm / n - between);
        const fit = Math.max(1, Math.floor(railLengthMm / piece + 1e-9));
        return t + Math.ceil((n * railsHigh) / fit - 1e-9);
      }, 0);
    }
  }
  const capped = capKind !== 'none';
  const capLm = capped ? fenceMm / 1000 : 0;
  const caps = capped && capLengthMm > 0 ? Math.ceil(capLm / (capLengthMm / 1000)) : 0;

  // Fixings for what the fence is clad in. Palings take nails; battens and
  // slats nails or stainless screws, whichever was asked.
  const claddingFixings = paling ? palings * railsHigh * Math.max(0, s.rules.nailsPerPalingPerRail || 0)
    : clad === 'batten' ? battens * railsHigh * Math.max(0, s.rules.fixingsPerBattenPerRail || 0)
      : slatRows * posts * Math.max(0, s.rules.fixingsPerSlatPerPost || 0);
  const nails = paling || fix === 'nails' ? claddingFixings : 0;
  const stainlessScrews = !paling && fix === 'screws' ? claddingFixings : 0;
  // Rails cut between posts: two ends to every rail in every bay, each
  // skew-screwed.
  const screws = railMode === 'between' ? bays * railsHigh * 2 * Math.max(0, s.rules.screwsPerRailEnd || 0) : 0;

  return {
    runs: lengths,
    runCount,
    totalMetres: Math.round((totalMm / 1000) * 100) / 100,
    fenceMetres: Math.round((fenceMm / 1000) * 100) / 100,

    heightMm: height.mm,
    railsHigh,

    bays,
    baysPerRun,
    // The widest bay on the fence, so it can be seen at a glance that nothing
    // is over the maximum.
    widestBayMm: Math.max(0, ...runMm.map((mm, i) => (baysPerRun[i] ? Math.round(mm / baysPerRun[i]) : 0))),
    maxSpacingMm,

    posts,
    cornerPosts: corners,
    endPosts: 2,
    linePosts: Math.max(0, posts - corners - 2 - extraForOpenings),
    // The extra ones a gateway costs. There are two posts at each opening and
    // this is how many of them the fence did not already have.
    openingPosts: extraForOpenings,
    postLengthMm,
    concreteBags: posts * Math.max(0, bagsPerPost),

    rails,
    railLm: Math.round(railLm * 10) / 10,
    railFix: railMode,
    palings,
    palingsPerRun,
    palingCoverMm,

    cladding: clad,
    gapMm,
    fixing: paling ? 'nails' : fix,
    battens,
    battensPerRun,
    slats,
    slatRows,
    slatLm: Math.round(slatLm * 10) / 10,

    topCap: capped,
    cap: capKind,
    layout: alternating ? 'alternating' : 'standard',
    gap: paling ? (gapKind || 'butted') : null,
    caps,
    capLm: Math.round(capLm * 10) / 10,
    nails,
    stainlessScrews,
    screws,
    topMm: levels.topMm,
    postTopMm: levels.postTopMm,
    title: fenceTitle({ layout: alternating ? 'alternating' : 'standard', heightMm: height.mm, cap: capKind, cladding: clad, gapMm }),

    openings: Math.max(0, openings),
    openingRuns,
    openingWidthMm,

    // What is actually covered once whole palings are counted, so an installer
    // knows there is one to rip down rather than finding out on site.
    // To the millimetre. A fence drawn by hand is 10.3004m long, and nobody
    // needs to be told there is 50.00937257025726mm to rip off a paling.
    palingOvercutMm: paling ? Math.round(Math.max(0, palings * palingCoverMm - fenceMm)) : 0,
  };
}

/**
 * A timber fence's labour (Kyle, 30/12/2026): the posts, the rails by the
 * metre of rail (cut between the posts dearer than fixed to their face), the
 * cladding by the metre of fence (screwed battens or slats dearer than
 * nailed), and anything else by the metre. Charge and cost in cents, each
 * its own line on the proposal; a rate left at nothing is left off.
 */
const blank = v => v === null || v === undefined || v === '' || !Number.isFinite(Number(v));
const cents = v => Math.round((Number(v) || 0) * 100);
export function labourRates(spec) {
  const l = readSpec(spec).labour;
  const factor = (v, d) => (Number(v) > 0 ? Number(v) : d);
  const bf = factor(l.betweenFactor, 2);
  const sf = factor(l.screwFactor, 3);
  const or = (own, base, f) => (blank(own) ? (Number(base) || 0) * f : Number(own));
  return {
    post: { charge: Number(l.perPost) || 0, cost: Number(l.costPerPost) || 0 },
    railFace: { charge: Number(l.railFace) || 0, cost: Number(l.railFaceCost) || 0 },
    railBetween: { charge: or(l.railBetween, l.railFace, bf), cost: or(l.railBetweenCost, l.railFaceCost, bf) },
    paling: { charge: Number(l.paling) || 0, cost: Number(l.palingCost) || 0 },
    batten: { charge: Number(l.batten) || 0, cost: Number(l.battenCost) || 0 },
    battenScrewed: { charge: or(l.battenScrewed, l.batten, sf), cost: or(l.battenScrewedCost, l.battenCost, sf) },
    slat: { charge: Number(l.slat) || 0, cost: Number(l.slatCost) || 0 },
    slatScrewed: { charge: or(l.slatScrewed, l.slat, sf), cost: or(l.slatScrewedCost, l.slatCost, sf) },
    other: { charge: Number(l.perMetre) || 0, cost: Number(l.costPerMetre) || 0 },
    betweenFactor: bf, screwFactor: sf,
  };
}

export function timberLabour({ plan, spec }) {
  if (!plan) return [];
  const r = labourRates(spec);
  const clad = plan.cladding || 'paling';
  const screwed = clad !== 'paling' && plan.fixing === 'screws';
  const cladRate = clad === 'paling' ? r.paling : screwed ? r[`${clad}Screwed`] : r[clad];
  const cladWords = clad === 'paling' ? 'Fit the palings'
    : `${screwed ? 'Screw' : 'Nail'} on the ${clad === 'slat' ? 'slats' : 'battens'}`;
  const rows = [
    { label: 'Dig, brace and concrete the posts', quantity: plan.posts, rate: r.post },
    plan.railFix === 'between'
      ? { label: 'Cut and fit the rails between the posts', quantity: plan.railLm, rate: r.railBetween }
      : { label: 'Fix the rails to the face of the posts', quantity: plan.railLm, rate: r.railFace },
    { label: cladWords, quantity: plan.fenceMetres, rate: cladRate },
    { label: 'Install the fence', quantity: plan.fenceMetres, rate: r.other },
  ];
  return rows
    .map(x => ({ label: x.label, quantity: x.quantity, charge: cents(x.rate.charge), cost: cents(x.rate.cost) }))
    .filter(x => x.quantity > 0 && x.charge > 0);
}

/** What it comes to, against the products picked in Presenter Setup. */
export function priceUp({ plan, spec, products }) {
  if (!plan) return null;
  const s = readSpec(spec);
  const height = s.heights.find(h => h.mm === plan.heightMm) || {};
  const find = id => (id ? products.find(p => p.id === id) : null);

  const alt = plan.layout === 'alternating';
  const clad = plan.cladding || 'paling';
  const packs = (n, c) => Math.ceil(n / (Number(c?.perPack) > 0 ? Number(c.perPack) : 1));
  const r = s.rules;
  const lines = [
    alt
      ? { key: 'post', label: `Posts 100 x 75, ${plan.postLengthMm}mm or longer`, qty: plan.posts, product: find(height.altPostProductId) }
      : { key: 'post', label: `Posts ${plan.postLengthMm}mm or longer`, qty: plan.posts, product: find(height.postProductId) },
    { key: 'concrete', label: 'Concrete', qty: plan.concreteBags, product: find(s.components.concrete.productId) },
  ];
  if (plan.rails > 0) {
    lines.push({ key: 'rail', label: `Rails (${plan.railsHigh} high${plan.railFix === 'between' ? ', cut between posts' : ''})`, qty: plan.rails, product: find(s.components.rail.productId) });
  }
  if (clad === 'paling') lines.push({ key: 'paling', label: 'Palings', qty: plan.palings, product: find(height.palingProductId) });
  if (clad === 'batten') {
    lines.push({ key: 'batten', label: `Battens ${r.battenWidthMm} x ${r.battenDepthMm}, ${plan.heightMm}mm`, qty: plan.battens, product: find(height.battenProductId) });
  }
  if (clad === 'slat') {
    lines.push({ key: 'slat', label: `Slats ${r.slatWidthMm} x ${r.slatDepthMm}, ${r.slatLengthMm}mm lengths (${plan.slatLm}m)`, qty: plan.slats, product: find(s.components.slat.productId) });
  }
  if (plan.nails > 0) {
    lines.push({ key: 'nail', label: `65mm galv nails (${plan.nails})`, qty: packs(plan.nails, s.components.nail), product: find(s.components.nail.productId) });
  }
  if (plan.stainlessScrews > 0) {
    lines.push({ key: 'stainlessScrew', label: `65mm stainless screws (${plan.stainlessScrews})`, qty: packs(plan.stainlessScrews, s.components.stainlessScrew), product: find(s.components.stainlessScrew.productId) });
  }
  if (plan.screws > 0) {
    lines.push({ key: 'screw', label: `100mm galv skew screws (${plan.screws})`, qty: packs(plan.screws, s.components.screw), product: find(s.components.screw.productId) });
  }
  if (plan.topCap) {
    lines.push(plan.cap === 'flat'
      ? { key: 'cap', label: '100 x 50 top cap', qty: plan.caps,
        product: find(s.components.capFlat.productId) || find(s.components.rail.productId) }
      : { key: 'cap', label: '65 x 35 grooved top cap', qty: plan.caps, product: find(s.components.cap.productId) });
  }

  const priced = lines.map(l => ({
    ...l,
    unitPrice: l.product?.unit_price || 0,
    total: (l.product?.unit_price || 0) * l.qty,
  }));

  const materials = priced.reduce((t, l) => t + l.total, 0);
  const labourLines = timberLabour({ plan, spec: s });
  const labour = labourLines.reduce((t, l) => t + l.charge * l.quantity, 0);

  return {
    lines: priced,
    labourLines,
    // Which parts have nothing picked for them yet, so a total that is light
    // says why rather than just being wrong.
    missing: priced.filter(l => !l.product).map(l => l.label),
    materials,
    labour: Math.round(labour),
    exGst: Math.round(materials + labour),
    incGst: Math.round((materials + labour) * 1.15),
  };
}

/**
 * How the fence reads on the quote: what it is, then what is and isn't
 * included, rather than a bullet for every post and bag of concrete (Kyle,
 * 23/12/2026). Goes to the proposal as its quote_wording.
 */
// gatesPicked: how many of the gateways have a gate picked for them, each on
// its own line of the quote, so only the rest say the gate isn't included.
export function quoteWording({ plan, lines = [], gatesPicked = 0, spec = null }) {
  if (!plan) return null;
  const metres = Number(plan.fenceMetres) || 0;
  const high = (plan.heightMm / 1000).toFixed(1);
  const inclusions = [];
  const exclusions = [];
  const alt = plan.layout === 'alternating';
  if (!plan.topCap) exclusions.push('No top cap included');
  if (alt) inclusions.push('Palings swap sides every bay (good-neighbour style) and cover the posts, so no posts show from either side');
  if (plan.openings > 0) {
    const width = plan.openingWidthMm > 0 ? `, ${(plan.openingWidthMm / 1000).toFixed(1)}m wide` : '';
    inclusions.push(`${plan.openings} gateway opening${plan.openings === 1 ? '' : 's'} left in the fence${width}`);
    const without = Math.max(0, plan.openings - gatesPicked);
    if (without > 0) {
      exclusions.push(without === plan.openings
        ? (without === 1 ? 'The gate itself' : 'The gates themselves')
        : `A gate for the other ${without === 1 ? 'gateway' : `${words(without)} gateways`}`);
    }
  }
  return {
    main: `Supply and install ${metres}m, ${high}m high ${alt ? 'alternating ' : ''}timber ${CLADDING_WORDS[plan.cladding] || 'paling'} fence using the following materials:`,
    materials: timberMaterials({ plan, lines, spec }),
    inclusions,
    exclusions,
  };
}

// ── What a fence is built from, for the quote (Kyle, 28/12/2026) ───────────
// "100 x 100 H4 timber posts", "100 x 50 H3.2 fence rails": the sizes and
// treatment off the products picked where their names give them, else the
// fence's own sizes.
const sizeOf = name => {
  const m = String(name || '').match(/(\d{2,3})\s*[x×]\s*(\d{2,3})(?:\s*[x×]\s*(\d{3,4}))?/i);
  return m ? { a: Number(m[1]), b: Number(m[2]), len: m[3] ? Number(m[3]) : null } : null;
};
const treatmentOf = name => {
  const m = String(name || '').match(/\bH\s?(\d(?:\.\d)?)\b/i);
  return m ? `H${m[1]}` : '';
};
const join = (...parts) => parts.filter(Boolean).join(' ');

export function timberMaterials({ plan, lines = [], spec = null }) {
  if (!plan) return [];
  const prod = key => lines.find(l => l.key === key && Number(l.qty) > 0)?.product || null;
  const has = key => lines.some(l => l.key === key && Number(l.qty) > 0);
  const out = [];
  const r = readSpec(spec || {}).rules;
  const alt = plan.layout === 'alternating';
  const clad = plan.cladding || 'paling';
  const post = prod('post');
  const ps = sizeOf(post?.name) || (alt ? { a: 100, b: 75 } : { a: 100, b: 100 });
  out.push(`${join(`${ps.a} x ${ps.b}`, treatmentOf(post?.name))} timber posts${clad === 'slat' ? `, at ${plan.maxSpacingMm || r.slatMaxSpacingMm}mm centres` : ''}`);
  if (plan.railsHigh > 0) {
    const rail = prod('rail');
    const rs = sizeOf(rail?.name) || { a: 100, b: 50 };
    out.push(`${join(`${rs.a} x ${rs.b}`, treatmentOf(rail?.name))} fence rails${plan.railsHigh ? `, ${plan.railsHigh} per bay` : ''}${
      plan.railFix === 'between' || alt ? ', cut and fitted between the posts' : ', fixed to the face of the posts'}`);
  }
  const fixedWith = plan.fixing === 'screws' ? '65mm stainless screws' : '65mm galvanised nails';
  if (clad === 'paling') {
    const paling = prod('paling');
    const pl = sizeOf(paling?.name);
    const pw = pl ? `${pl.a} x ${pl.b}${pl.len ? ` x ${pl.len}mm` : ''}` : `${r.palingWidthMm || 150}mm wide`;
    const gap = { butted: 'butted together', gap25: 'with a 25mm gap between them', overlap: 'overlapped 50mm, in two layers' }[plan.gap] || 'butted together';
    out.push(`${join(pw, treatmentOf(paling?.name))} palings, ${gap}`);
  } else if (clad === 'batten') {
    const b = prod('batten');
    const bs = sizeOf(b?.name) || { a: r.battenWidthMm, b: r.battenDepthMm };
    out.push(`${join(`${bs.a} x ${bs.b}`, treatmentOf(b?.name))} timber battens, ${plan.gapMm}mm gaps, fixed to the rails with ${fixedWith}`);
  } else {
    const sl = prod('slat');
    const ss = sizeOf(sl?.name) || { a: r.slatWidthMm, b: r.slatDepthMm };
    out.push(`${join(`${ss.a} x ${ss.b}`, treatmentOf(sl?.name))} timber slats laid horizontally, ${plan.gapMm}mm gaps, fixed straight to the posts with ${fixedWith}`);
  }
  if (plan.topCap) {
    const cap = prod('cap');
    const name = plan.cap === 'flat' ? '100 x 50' : '65 x 35 grooved';
    out.push(`${join(name, treatmentOf(cap?.name))} timber top cap`);
  }
  if (clad === 'paling' && has('nail')) out.push('65mm galvanised nails');
  if (has('screw')) out.push('100mm galvanised skew screws');
  out.push(`Posts concreted in, minimum ${r.embedmentMm || 600}mm deep`);
  return out;
}

/** Aluminium, chain link, composite and the Urban Group models: the parts picked. */
export function styleMaterials({ plan, lines = [], spec = null }) {
  if (!plan) return [];
  const out = [];
  for (const l of lines) {
    if (!(Number(l.qty) > 0) || l.key === 'concrete') continue;
    const text = String(l.product?.quote_description || l.product?.name || l.label || '').replace(/\s+/g, ' ').trim();
    if (text && !out.includes(text)) out.push(text);
  }
  if (lines.some(l => l.key === 'concrete' && Number(l.qty) > 0) || (!plan.postsIncluded && plan.posts > 0)) {
    out.push(`Posts concreted in, minimum ${readSpec(spec || {}).rules.embedmentMm || 600}mm deep`);
  }
  return out;
}

/**
 * One list of inclusions and one of exclusions for everything priced together
 * (Kyle, 28/12/2026): each line's own description stays with it, and the
 * lists all go after the last one rather than repeating under every line.
 * items: [{ wording, label }]; a label puts its name before its inclusions,
 * e.g. "Gate: hinged on the left-hand side".
 */
export function combineWording(items) {
  const list = items.filter(x => x && x.wording);
  if (!list.length) return [];
  const inclusions = [];
  const exclusions = [];
  const add = (to, v) => { const t = String(v || '').trim(); if (t && !to.includes(t)) to.push(t); };
  for (const x of list) {
    for (const v of x.wording.inclusions || []) add(inclusions, x.label ? `${x.label}: ${v.charAt(0).toLowerCase()}${v.slice(1)}` : v);
    for (const v of x.wording.exclusions || []) add(exclusions, v);
  }
  return list.map((x, i) => ({
    ...x.wording,
    inclusions: i === list.length - 1 ? inclusions : [],
    exclusions: i === list.length - 1 ? exclusions : [],
  }));
}

// ── The other styles ────────────────────────────────────────────────────────

/**
 * Aluminium, chain link and composite: bays and posts counted the Urban Group
 * way (runs, corners, gateways), then each part picked for the style in
 * Presenter Setup, so many per bay, post, metre or gateway.
 */
export function styleTakeOff({ styleKey, runs, heightMm, spec, openings = 0, openingWidthMm = 0 }) {
  const style = readSpec(spec).styles[styleKey];
  if (!style || !Number(heightMm)) return null;
  const plan = urbanTakeOff({ runs, panelWidthMm: style.bayWidthMm, gates: openings, gateWidthMm: openingWidthMm });
  if (!plan) return null;
  return {
    ...plan,
    style: styleKey, styleLabel: style.label, heightMm: Number(heightMm),
    bays: plan.panels, posts: plan.postsInFence, openings: Math.max(0, openings), openingWidthMm,
  };
}

export function priceStyle({ plan, spec, products }) {
  if (!plan) return null;
  const s = readSpec(spec);
  const style = s.styles[plan.style];
  const find = id => (id ? products.find(p => p.id === id) : null);
  const count = { bay: plan.bays, post: plan.posts, metre: plan.fenceMetres, gateway: plan.openings };
  const lines = style.parts
    .filter(p => !p.heightMm || p.heightMm === plan.heightMm)
    .map((p, i) => {
      const product = find(p.productId);
      const raw = p.qty * (count[p.per] || 0);
      // Whole products, except by the metre, which is bought by the metre.
      const qty = p.per === 'metre' ? Math.round(raw * 100) / 100 : Math.ceil(raw - 1e-9);
      return {
        key: `part-${i}`, label: product?.name || 'A part not picked yet', qty, product,
        unitPrice: product?.unit_price || 0, total: (product?.unit_price || 0) * qty,
      };
    })
    .filter(l => l.qty > 0);
  const materials = lines.reduce((t, l) => t + l.total, 0);
  const labour = Math.round((style.labour.perMetre || 0) * 100) * plan.fenceMetres
    + Math.round((style.labour.perPost || 0) * 100) * plan.posts;
  return {
    lines, missing: lines.filter(l => !l.product).map(l => l.label),
    materials, labour: Math.round(labour),
    exGst: Math.round(materials + labour), incGst: Math.round((materials + labour) * 1.15),
  };
}

export function styleWording({ plan, lines = [], gatesPicked = 0, spec = null }) {
  if (!plan) return null;
  const inclusions = [];
  const exclusions = [];
  if (plan.openings > 0) {
    const width = plan.openingWidthMm > 0 ? `, ${(plan.openingWidthMm / 1000).toFixed(1)}m wide` : '';
    inclusions.push(`${plan.openings} gateway opening${plan.openings === 1 ? '' : 's'} left in the fence${width}`);
    const without = Math.max(0, plan.openings - gatesPicked);
    if (without > 0) {
      exclusions.push(without === plan.openings
        ? (without === 1 ? 'The gate itself' : 'The gates themselves')
        : `A gate for the other ${without === 1 ? 'gateway' : `${words(without)} gateways`}`);
    }
  }
  return {
    main: `Supply and install ${plan.fenceMetres}m, ${(plan.heightMm / 1000).toFixed(1)}m high ${plan.styleLabel.toLowerCase()} fence using the following materials:`,
    materials: styleMaterials({ plan, lines, spec }),
    inclusions, exclusions,
  };
}

// ── Demolition, disposal and painting: each its own line (Kyle, 27/12/2026) ──

/**
 * The old fence, from what was measured: its length in metres, or its face in
 * square metres, and how high it is. Either way gives the other.
 */
export function oldFence({ amount, unit = 'm', heightM }) {
  const h = Number(heightM);
  const a = Number(amount);
  if (!(a > 0) || !(h > 0)) return null;
  const metres = unit === 'm2' ? a / h : a;
  return { metres: Math.round(metres * 100) / 100, m2: Math.round(metres * h * 100) / 100, heightM: h };
}

/**
 * An extra priced off a Price List product (Kyle, 30/12/2026): the product's
 * price and cost, and its picture as the quote line's thumbnail, the way a
 * skip bin's is. Null when no product is picked, or it isn't on the list.
 */
export function productExtra({ productId, products = [], qty, key }) {
  const product = productId ? (products || []).find(p => p.id === productId) : null;
  if (!product || !(qty > 0)) return null;
  const q = Math.round(qty * 100) / 100;
  return {
    product,
    lines: [{ key, label: product.name, qty: q, product, unitPrice: product.unit_price || 0, total: (product.unit_price || 0) * q }],
    labour: [],
    exGst: Math.round((product.unit_price || 0) * q),
  };
}

export function demolitionLine({ old, spec, products = [] }) {
  if (!old) return null;
  const d = readSpec(spec).demolition;
  const wording = {
    main: `Demolish and remove ${old.metres}m of existing fence (about ${old.m2}m² of fence face).`,
    inclusions: ['Old fence posts pulled or cut below ground level'],
    exclusions: [],
  };
  const own = productExtra({ productId: d.productId, products, qty: old.metres, key: 'demolish' });
  if (own) return { ...own, wording, mediaProductId: own.product.id, unpriced: own.exGst <= 0 };
  return {
    labour: [{ label: 'Demolish and remove the existing fence', quantity: old.metres,
      charge: Math.round((d.perMetre || 0) * 100), cost: Math.round((d.costPerMetre || 0) * 100) }],
    lines: [],
    exGst: Math.round((d.perMetre || 0) * 100 * old.metres),
    wording: {
      main: `Demolish and remove ${old.metres}m of existing fence (about ${old.m2}m² of fence face).`,
      inclusions: ['Old fence posts pulled or cut below ground level'],
      exclusions: [],
    },
    unpriced: !(d.perMetre > 0),
  };
}

/** The smallest bin that holds the waste; the biggest, as many as it takes, if none does. */
export function pickBins({ old, spec }) {
  if (!old) return null;
  const { wastePerM2, bins } = readSpec(spec).disposal;
  if (!bins.length) return null;
  const volume = Math.round(old.m2 * wastePerM2 * 100) / 100;
  const fits = bins.find(b => b.m3 >= volume);
  if (fits) return { bin: fits, count: 1, volume };
  const biggest = bins[bins.length - 1];
  return { bin: biggest, count: Math.ceil(volume / biggest.m3), volume };
}

export function disposalLine({ old, spec, products = [], choice = null }) {
  const pick = choice || pickBins({ old, spec });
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
      main: `Supply ${count === 1 ? 'a' : count} ${name}${count === 1 ? '' : 's'} and dispose of the old fence (about ${volume}m³ of waste).`,
      inclusions: ['Skip bin delivery and collection', 'Disposal fees for the old fence'],
      exclusions: [],
    },
    unpriced: exGst <= 0,
  };
}

/** sides: 1 or 2. Timber fences only. */
export function paintingLine({ plan, sides = 1, spec, products = [] }) {
  if (!plan || !(sides > 0)) return null;
  const p = readSpec(spec).painting;
  const m2 = Math.round(plan.fenceMetres * (plan.heightMm / 1000) * sides * 100) / 100;
  const own = productExtra({ productId: p.productId, products, qty: m2, key: 'paint' });
  if (own) {
    return {
      ...own, m2, mediaProductId: own.product.id, unpriced: own.exGst <= 0,
      wording: {
        main: `Paint or stain the new fence, ${sides === 2 ? 'both sides' : 'one side'} (${m2}m²).`,
        inclusions: ['Two coats of paint or stain'],
        exclusions: ['Paint or stain colour is the customer\'s choice, confirmed before we start'],
      },
    };
  }
  return {
    m2,
    labour: [{ label: `Paint or stain the fence (${sides === 2 ? 'both sides' : 'one side'})`, quantity: m2,
      charge: Math.round((p.perM2 || 0) * 100), cost: Math.round((p.costPerM2 || 0) * 100) }],
    lines: [],
    exGst: Math.round((p.perM2 || 0) * 100 * m2),
    wording: {
      main: `Paint or stain the new fence, ${sides === 2 ? 'both sides' : 'one side'} (${m2}m²).`,
      inclusions: ['Two coats of paint or stain'],
      exclusions: ['Paint or stain colour is the customer\'s choice, confirmed before we start'],
    },
    unpriced: !(p.perM2 > 0),
  };
}

// ── Urban Group models under each style (Kyle, 28/12/2026) ─────────────────
//
// Every Urban Group range on the Price List, offered under aluminium, chain
// link and composite. A model brings its own panel sizes (read from the panel
// names, "Fresno Fence Panel 1800 x 2400mm Black"), its posts and its prices,
// all off the Price List (urbanFence.js buildCatalogue), so the materials list
// follows the model. Nothing about a model is written down in here.

/** The Urban Group models on the Price List: range, heights, colours, panels. */
export function urbanModels(products) {
  const cat = buildCatalogue(products || []);
  const by = new Map();
  for (const p of cat.panels) {
    if (!(p.widthMm > 0) || !(p.heightMm > 0)) continue;
    if (!by.has(p.range)) by.set(p.range, { range: p.range, panels: [] });
    by.get(p.range).panels.push(p);
  }
  const models = [...by.values()].map(m => {
    const widths = [...new Set(m.panels.map(p => p.widthMm))].sort((a, b) => a - b);
    return {
      ...m,
      heights: [...new Set(m.panels.map(p => p.heightMm))].sort((a, b) => a - b),
      finishes: [...new Set(m.panels.map(p => p.finish))],
      sub: `${widths.join(' / ')}mm panels`,
    };
  }).sort((a, b) => a.range.localeCompare(b.range));
  return { models, posts: cat.posts };
}

/** The colours a model comes in at this height. */
export function modelFinishes(model, heightMm) {
  return [...new Set((model?.panels || []).filter(p => p.heightMm === Number(heightMm)).map(p => p.finish))];
}

/** The panel for this height and colour: the widest, which is the fewest panels. */
export function modelPanel(model, heightMm, finish) {
  const at = (model?.panels || []).filter(p => p.heightMm === Number(heightMm));
  const coloured = at.filter(p => !finish || p.finish === finish);
  const list = coloured.length ? coloured : at;
  return [...list].sort((a, b) => b.widthMm - a.widthMm)[0] || null;
}

export function modelTakeOff({ catalogue, range, heightMm, finish = null, runs, openings = 0, openingWidthMm = 0, styleKey, spec }) {
  const model = (catalogue?.models || []).find(m => m.range === range);
  const panel = modelPanel(model, heightMm, finish);
  if (!panel) return null;
  const plan = urbanTakeOff({
    runs, panelWidthMm: panel.widthMm, gates: openings, gateWidthMm: openingWidthMm, postsIncluded: panel.includesPosts,
  });
  if (!plan) return null;
  const style = readSpec(spec).styles[styleKey];
  const post = panel.includesPosts ? null
    : suggestPost(catalogue.posts, { heightMm: Number(heightMm), range, finish: panel.finish });
  return {
    ...plan,
    style: styleKey, model: range, finish: panel.finish, panel, post,
    styleLabel: `${range} ${style?.label || ''}`.trim(),
    heightMm: Number(heightMm), bays: plan.panels, posts: plan.postsInFence,
    openings: Math.max(0, openings), openingWidthMm,
    title: `${range} ${(style?.label || 'fence').toLowerCase()} fence - ${Number(heightMm)} high - ${panel.widthMm} panels${panel.finish && panel.finish !== 'Standard' ? ` - ${panel.finish}` : ''}`,
  };
}

/** A model's materials off the Price List: its panels, its posts, concrete; labour at the style's rates. */
export function priceModel({ plan, spec, products = [] }) {
  if (!plan?.panel) return null;
  const s = readSpec(spec);
  const style = s.styles[plan.style] || {};
  const concrete = s.components.concrete.productId ? products.find(p => p.id === s.components.concrete.productId) : null;
  const lines = [
    { key: 'panel', label: plan.panel.name, qty: plan.panels, product: plan.panel.product },
    ...(plan.postsIncluded ? [] : [{ key: 'post', label: `Posts for the ${plan.model}`, qty: plan.posts, product: plan.post?.product || null }]),
    ...(plan.postsIncluded || !(s.rules.bagsPerPost > 0) ? [] : [{ key: 'concrete', label: 'Concrete', qty: plan.postsInFence * s.rules.bagsPerPost, product: concrete }]),
  ].filter(l => l.qty > 0).map(l => ({
    ...l, unitPrice: l.product?.unit_price || 0, total: (l.product?.unit_price || 0) * l.qty,
  }));
  const materials = lines.reduce((t, l) => t + l.total, 0);
  const labour = Math.round((style.labour?.perMetre || 0) * 100) * plan.fenceMetres
    + Math.round((style.labour?.perPost || 0) * 100) * plan.postsInFence;
  return {
    lines, missing: lines.filter(l => !l.product).map(l => l.label),
    materials, labour: Math.round(labour),
    exGst: Math.round(materials + labour), incGst: Math.round((materials + labour) * 1.15),
  };
}
