import { cutFromStock } from './deckBuild';
import { productExtra } from './palingFence.js';

// A timber pole retaining wall (Kyle, 30/12/2026).
//
// Kyle keeps his walls under 1.5m, which is what a wall can be without a
// building consent when nothing is pressing down on the ground behind it
// (a driveway, a house, a slope: a "surcharge"). Over 1.5m, or with a
// surcharge, the calculator still prices it but says it may need consent and
// an engineered design.
//
// How it goes together, and the words used here:
//   posts   in the ground along the wall, at so many mm centres. Which post
//           follows the height: 125x125 square up to 500mm, 150 SED poles to
//           1m, 200 SED poles to 1.5m. Each post goes into the ground so far
//           for every mm it stands out of it, and is bought in the shortest
//           stock length that covers both.
//   rails   150x50 laid one above another behind the posts, from the ground
//           to the top of the wall, each screwed to every post it crosses.
//           Bought in 4.8m and 6m lengths, whichever mix wastes least; a
//           joint always lands on a post.
//   drainage filter cloth up the back of the wall, a Nova coil drain along
//           the bottom, drainage metal behind the wall from the bottom up to
//           the underside of the top rail, and topsoil over the metal.
//
// Every figure below is a STARTING POINT for Kyle to check. They are edited
// in Presenter Setup › Retaining Wall Calculator, and this file only does the
// arithmetic they feed. It is not an engineer's design.

const r2 = v => Math.round(v * 100) / 100;
const r3 = v => Math.round(v * 1000) / 1000;
const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);
const pos = (v, d) => (num(v, d) > 0 ? num(v, d) : d);

// The Bunnings codes from Kyle's account manager's pricing. A length with no
// product picked in Setup is matched to the Price List product carrying its
// code (in the SKU or the name), so poles already loaded are found.
export const DEFAULT_WALL_SPEC = {
  version: 1,
  posts: [
    {
      key: 'sq125', label: '125 x 125 square post', short: '125 SQ', shape: 'square', sizeMm: 125, upToMm: 500, spacingMm: 1200,
      lengths: [
        { mm: 1500, code: '0276405', productId: null }, { mm: 1800, code: '0276408', productId: null },
        { mm: 2100, code: '0276411', productId: null }, { mm: 2400, code: '0276414', productId: null },
        { mm: 2700, code: '0276417', productId: null }, { mm: 3000, code: '0276420', productId: null },
        { mm: 3600, code: '0276423', productId: null },
      ],
    },
    {
      key: 'sed150', label: '150 SED pole', short: '150 SED', shape: 'round', sizeMm: 150, upToMm: 1000, spacingMm: 1200,
      lengths: [
        { mm: 1800, code: '0210187', productId: null }, { mm: 2400, code: '0210190', productId: null },
        { mm: 2700, code: '0210196', productId: null }, { mm: 3000, code: '0210206', productId: null },
        { mm: 3600, code: '0210208', productId: null },
      ],
    },
    {
      key: 'sed200', label: '200 SED pole', short: '200 SED', shape: 'round', sizeMm: 200, upToMm: 1500, spacingMm: 1000,
      lengths: [
        { mm: 1800, code: '0210302', productId: null }, { mm: 2400, code: '0210312', productId: null },
        { mm: 2700, code: '0210318', productId: null }, { mm: 3000, code: '0210321', productId: null },
        { mm: 3600, code: '0210326', productId: null },
      ],
    },
  ],
  rules: {
    embedPerHeight: 1.4,      // mm in the ground for every mm out of it
    minEmbedMm: 600,
    consentOverMm: 1500,
    railDepthMm: 150,         // each rail covers this much of the wall's height
    railThickMm: 50,
    screwsPerRailPerPost: 2,
    concreteBagsPerPost: 2,
    drainageDepthMm: 400,     // the drainage metal, from the back of the wall
    topsoilMm: 150,
  },
  rail: {
    label: '150 x 50 H4 rail',
    lengths: [{ mm: 4800, productId: null }, { mm: 6000, productId: null }],
  },
  components: {
    screw: { label: '100mm galvanised screws', productId: null, perPack: 1 },
    concrete: { label: 'Concrete (bags)', productId: null },
    cloth: { label: 'Filter cloth', productId: null, perPackM2: 0 },
    drain: { label: 'Nova coil drain', productId: null, perCoilM: 0 },
    metal: { label: 'Drainage metal (m³)', productId: null },
    topsoil: { label: 'Topsoil (m³)', productId: null },
  },
  // The quote line's picture: an install photo, or left to the dearest part.
  mediaProductId: null,
  labour: {
    perPost: 0, costPerPost: 0,               // dig, set and concrete each post
    perRailMetre: 0, costPerRailMetre: 0,     // each metre of rail, cut and screwed on
    perDrainMetre: 0, costPerDrainMetre: 0,   // each metre of wall: cloth, coil drain, metal, topsoil
    perM2: 0, costPerM2: 0,                   // anything else, per m² of wall face
  },
  demolition: { perM2: 0, costPerM2: 0, productId: null },
  disposal: {
    wastePerM2: 0.3,
    bins: [
      { id: 'b3', m3: 3, price: 0, cost: 0, productId: null },
      { id: 'b6', m3: 6, price: 0, cost: 0, productId: null },
      { id: 'b9', m3: 9, price: 0, cost: 0, productId: null },
    ],
  },
  painting: { perM2: 0, costPerM2: 0, productId: null },
  sculpting: { perM2: 0, costPerM2: 0, productId: null },
  lawn: { perM2: 0, costPerM2: 0, productId: null },
};

function readLengths(list, d) {
  const src = Array.isArray(list) ? list : d;
  return src.map(l => ({ mm: num(l?.mm, 0), code: String(l?.code || ''), productId: l?.productId || null }))
    .filter(l => l.mm > 0).sort((a, b) => a.mm - b.mm);
}

function readRate(v, d) {
  const o = v && typeof v === 'object' ? v : {};
  return { perM2: num(o.perM2, d.perM2), costPerM2: num(o.costPerM2, d.costPerM2), productId: o.productId || null };
}

/** The stored setup, filled out with the starting figures for anything missing. */
export function readWallSpec(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const D = DEFAULT_WALL_SPEC;
  const posts = (Array.isArray(s.posts) && s.posts.length ? s.posts : D.posts).map((p, i) => {
    const d = D.posts.find(x => x.key === p?.key) || D.posts[Math.min(i, D.posts.length - 1)];
    return {
      key: String(p?.key || `post-${i}`),
      label: String(p?.label ?? d.label),
      short: String(p?.short ?? d.short ?? p?.label ?? ''),
      shape: p?.shape === 'square' || p?.shape === 'round' ? p.shape : d.shape,
      sizeMm: pos(p?.sizeMm, d.sizeMm),
      upToMm: pos(p?.upToMm, d.upToMm),
      spacingMm: pos(p?.spacingMm, d.spacingMm),
      lengths: readLengths(p?.lengths, d.lengths),
    };
  }).sort((a, b) => a.upToMm - b.upToMm);
  const rules = {};
  for (const [k, v] of Object.entries(D.rules)) rules[k] = num(s.rules?.[k], v);
  for (const k of ['embedPerHeight', 'railDepthMm', 'consentOverMm']) if (!(rules[k] > 0)) rules[k] = D.rules[k];
  const components = {};
  for (const [k, v] of Object.entries(D.components)) components[k] = { ...v, ...(s.components?.[k] || {}), label: s.components?.[k]?.label || v.label };
  const labour = {};
  for (const [k, v] of Object.entries(D.labour)) labour[k] = num(s.labour?.[k], v);
  const bins = (Array.isArray(s.disposal?.bins) ? s.disposal.bins : D.disposal.bins)
    .map((b, i) => ({ id: String(b?.id || `bin-${i}`), m3: num(b?.m3, 0), price: num(b?.price, 0), cost: num(b?.cost, 0), productId: b?.productId || null }))
    .filter(b => b.m3 > 0).sort((a, b) => a.m3 - b.m3);
  return {
    version: 1,
    posts,
    rules,
    rail: { label: String(s.rail?.label || D.rail.label), lengths: readLengths(s.rail?.lengths, D.rail.lengths) },
    components,
    mediaProductId: s.mediaProductId || null,
    labour,
    demolition: readRate(s.demolition, D.demolition),
    disposal: { wastePerM2: num(s.disposal?.wastePerM2, D.disposal.wastePerM2), bins },
    painting: readRate(s.painting, D.painting),
    sculpting: readRate(s.sculpting, D.sculpting),
    lawn: readRate(s.lawn, D.lawn),
  };
}

/** A length's product: the one picked in Setup, or the Price List's with its code. */
export function productForLength(l, products = []) {
  if (l?.productId) return products.find(p => p.id === l.productId) || null;
  const code = String(l?.code || '').trim();
  if (!code) return null;
  return products.find(p => String(p.sku || '').trim() === code)
    || products.find(p => String(p.name || '').includes(code)) || null;
}

/** The post for a wall this high: the first whose limit it's within, else the biggest. */
export function postFor(spec, heightMm) {
  const s = readWallSpec(spec);
  return s.posts.find(p => heightMm <= p.upToMm) || s.posts[s.posts.length - 1];
}

/** How far a post goes in, and the stock length that covers it. */
export function postLengthFor({ post, heightMm, rules }) {
  const embedMm = Math.max(rules.minEmbedMm, Math.round(heightMm * rules.embedPerHeight));
  const needMm = heightMm + embedMm;
  const stock = post.lengths.find(l => l.mm >= needMm) || null;
  return { embedMm, needMm, stock, tooShort: !stock, lengthMm: stock ? stock.mm : (post.lengths[post.lengths.length - 1]?.mm || 0) };
}

export const SURCHARGES = [
  { key: 'none', label: 'Nothing above it', sub: 'Lawn or garden behind' },
  { key: 'driveway', label: 'A driveway or parking', sub: 'Cars on the ground behind' },
  { key: 'building', label: 'A house or building', sub: 'Close to the top of the wall' },
  { key: 'slope', label: 'A steep slope', sub: 'The ground keeps rising behind' },
];

export const CONSENT_WARNING = 'This looks like it may require council consent and an engineered design plan.';

/**
 * Rails for one course, cut so every joint lands on a post: pieces of whole
 * bays up to `bays` long, the last piece whatever is left.
 */
function coursePieces(lengthMm, spacingMm, baysEach) {
  const pieces = [];
  let left = lengthMm;
  const piece = baysEach * spacingMm;
  while (left > piece + 0.5) { pieces.push(piece); left -= piece; }
  if (left > 0.5) pieces.push(left);
  return pieces;
}

/**
 * The rails, cut from the stock lengths with the least waste: every way of
 * grouping whole bays into a piece that fits the longest length is tried,
 * and the offcuts of one piece are used for others where they fit.
 */
export function railCut({ lengthMm, spacingMm, courses, stock }) {
  const longest = Math.max(0, ...stock.map(l => l.mm));
  if (!(lengthMm > 0) || !(courses > 0)) return { ...cutFromStock([], stock), baysEach: 0, pieces: [] };
  const maxBays = Math.max(1, Math.floor(longest / spacingMm + 1e-9));
  let best = null;
  for (let b = maxBays; b >= 1; b--) {
    const one = coursePieces(lengthMm, spacingMm, b);
    const pieces = Array.from({ length: courses }, () => one).flat();
    const cut = cutFromStock(pieces, stock);
    if (!best || cut.wasteMm < best.wasteMm - 0.5 || (Math.abs(cut.wasteMm - best.wasteMm) <= 0.5 && cut.lengths < best.lengths)) {
      best = { ...cut, baysEach: b, pieces };
    }
  }
  return best;
}

/**
 * The take-off: everything the wall needs, from its length and height.
 * lengthM in metres, heightMm in mm; postKey to use another post than the
 * height calls for.
 */
export function wallTakeOff({ lengthM, heightMm, surcharge = 'none', spec: stored, products = [], postKey = null }) {
  const spec = readWallSpec(stored);
  const L = Number(lengthM) || 0;
  const H = Math.round(Number(heightMm) || 0);
  if (!(L > 0) || !(H > 0)) return null;
  const R = spec.rules;
  const auto = postFor(spec, H);
  const post = (postKey && spec.posts.find(p => p.key === postKey)) || auto;
  const lengthMm = Math.round(L * 1000);
  const bays = Math.max(1, Math.ceil(lengthMm / post.spacingMm - 1e-9));
  const posts = bays + 1;
  const spacingMm = Math.round(lengthMm / bays);
  const pl = postLengthFor({ post, heightMm: H, rules: R });

  const courses = Math.ceil(H / R.railDepthMm - 1e-9);
  const stock = spec.rail.lengths.map(l => ({ mm: l.mm, productId: l.productId,
    price: (l.productId ? products.find(p => p.id === l.productId)?.unit_price : 0) || 0 }));
  const rails = railCut({ lengthMm, spacingMm, courses, stock });
  const railMetres = r2((lengthMm * courses) / 1000);
  // The job uses what's cut; the order is whole lengths.
  const boughtMm = rails.byLength.reduce((t, l) => t + l.mm * l.count, 0);
  const usedShare = boughtMm ? (lengthMm * courses) / boughtMm : 1;

  const screws = courses * posts * R.screwsPerRailPerPost;
  const concreteBags = posts * R.concreteBagsPerPost;
  const faceM2 = r2(L * H / 1000);
  const clothM2 = faceM2;
  const metalHeightMm = Math.max(0, H - R.railDepthMm);
  const metalM3 = r3(L * (metalHeightMm / 1000) * (R.drainageDepthMm / 1000));
  const topsoilM3 = r3(L * (R.topsoilMm / 1000) * (R.drainageDepthMm / 1000));

  const warnings = [];
  const consent = H > R.consentOverMm || (surcharge && surcharge !== 'none');
  if (consent) warnings.push(CONSENT_WARNING);
  if (pl.tooShort) warnings.push(`A ${post.label} for this wall needs to be ${pl.needMm}mm long, longer than any length set up. Priced at ${pl.lengthMm}mm: check it.`);
  if (H > post.upToMm) warnings.push(`${post.label}s are set up for walls up to ${post.upToMm}mm.`);

  return {
    lengthM: r2(L), lengthMm, heightMm: H, surcharge, consent,
    faceM2,
    post, autoPost: auto, postChoice: spec.posts.map(p => ({ key: p.key, label: p.label, upToMm: p.upToMm, spacingMm: p.spacingMm })),
    posts: { count: posts, bays, spacingMm, setSpacingMm: post.spacingMm, ...pl },
    rails: { courses, metres: railMetres, cut: rails, usedShare, baysEach: rails.baysEach },
    screws, concreteBags,
    drainage: { clothM2, drainM: r2(L), metalM3, metalHeightMm, topsoilM3, depthMm: R.drainageDepthMm, topsoilMm: R.topsoilMm },
    warnings,
    spec,
  };
}

/** The wall priced: material lines (exact against order) and labour. */
export function priceWall({ take, products = [] }) {
  if (!take) return null;
  const { spec } = take;
  const C = spec.components;
  const find = id => (id ? products.find(p => p.id === id) || null : null);
  const lines = [];
  const pm = take.posts.lengthMm;
  lines.push({
    key: 'posts', label: `${take.post.label}, ${(pm / 1000).toFixed(1)}m`, qty: take.posts.count, order: take.posts.count, unit: 'posts',
    product: productForLength(take.posts.stock || take.post.lengths[take.post.lengths.length - 1], products),
  });
  for (const l of take.rails.cut.byLength) {
    const stockLen = spec.rail.lengths.find(x => x.mm === l.mm);
    lines.push({
      key: `rail-${l.mm}`, label: `${spec.rail.label}, ${(l.mm / 1000).toFixed(1)}m lengths`,
      qty: r3(l.count * take.rails.usedShare), order: l.count, unit: 'lengths', product: find(stockLen?.productId),
    });
  }
  if (!take.rails.cut.byLength.length && take.rails.cut.metres) {
    lines.push({ key: 'rail', label: `${spec.rail.label} (metres)`, qty: take.rails.metres, order: take.rails.cut.metres, unit: 'm', product: null });
  }
  const pack = C.screw.perPack > 1 ? C.screw.perPack : 1;
  lines.push({
    key: 'screws', label: pack > 1 ? `${C.screw.label}: ${take.screws}, boxes of ${pack}` : C.screw.label,
    qty: pack > 1 ? r3(take.screws / pack) : take.screws, order: Math.ceil(take.screws / pack), unit: pack > 1 ? 'boxes' : 'screws',
    used: take.screws, leftover: Math.ceil(take.screws / pack) * pack - take.screws, product: find(C.screw.productId),
  });
  lines.push({ key: 'concrete', label: C.concrete.label, qty: take.concreteBags, order: take.concreteBags, unit: 'bags', product: find(C.concrete.productId) });
  const d = take.drainage;
  const clothPack = C.cloth.perPackM2 > 0 ? C.cloth.perPackM2 : 0;
  lines.push({
    key: 'cloth', label: clothPack ? `${C.cloth.label}: ${d.clothM2}m², rolls of ${clothPack}m²` : `${C.cloth.label} (m²)`,
    qty: clothPack ? r3(d.clothM2 / clothPack) : d.clothM2, order: clothPack ? Math.ceil(d.clothM2 / clothPack - 1e-9) : d.clothM2,
    unit: clothPack ? 'rolls' : 'm²', product: find(C.cloth.productId),
  });
  const coil = C.drain.perCoilM > 0 ? C.drain.perCoilM : 0;
  lines.push({
    key: 'drain', label: coil ? `${C.drain.label}: ${d.drainM}m, coils of ${coil}m` : `${C.drain.label} (m)`,
    qty: coil ? r3(d.drainM / coil) : d.drainM, order: coil ? Math.ceil(d.drainM / coil - 1e-9) : d.drainM,
    unit: coil ? 'coils' : 'm', product: find(C.drain.productId),
  });
  lines.push({ key: 'metal', label: C.metal.label, qty: d.metalM3, order: d.metalM3, unit: 'm³', product: find(C.metal.productId) });
  lines.push({ key: 'topsoil', label: C.topsoil.label, qty: d.topsoilM3, order: d.topsoilM3, unit: 'm³', product: find(C.topsoil.productId) });

  const priced = lines.filter(l => l.qty > 0).map(l => ({
    ...l, unitPrice: l.product?.unit_price || 0, total: Math.round((l.product?.unit_price || 0) * l.qty),
  }));
  const L = spec.labour;
  const cents = v => Math.round((Number(v) || 0) * 100);
  const labour = [
    { label: 'Dig, set and concrete the posts', quantity: take.posts.count, charge: cents(L.perPost), cost: cents(L.costPerPost) },
    { label: 'Cut and screw on the rails', quantity: take.rails.metres, charge: cents(L.perRailMetre), cost: cents(L.costPerRailMetre) },
    { label: 'Filter cloth, drain coil, drainage metal and topsoil', quantity: take.lengthM, charge: cents(L.perDrainMetre), cost: cents(L.costPerDrainMetre) },
    { label: 'Build the retaining wall', quantity: take.faceM2, charge: cents(L.perM2), cost: cents(L.costPerM2) },
  ].filter(l => l.quantity > 0 && l.charge > 0);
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

/** What's bought against what the job uses, where they differ. */
export function wallOrder(priced) {
  return (priced?.lines || []).filter(l => l.order != null && l.order > l.qty + 1e-9).map(l => ({
    key: l.key, name: l.product?.name || l.label, used: l.used ?? l.qty, order: l.order, unit: l.unit || '',
    leftover: l.leftover ?? r3(l.order - l.qty),
  }));
}

/** The product the quote line shows: the install photo set up, else the post. */
export function wallLineProduct({ priced, spec, products = [] }) {
  const s = readWallSpec(spec);
  if (s.mediaProductId) {
    const p = products.find(x => x.id === s.mediaProductId);
    if (p) return p;
  }
  return (priced?.lines || []).find(l => l.key === 'posts' && l.product)?.product || null;
}

/** How the wall reads on the quote. */
export function wallWording({ take, priced }) {
  if (!take) return null;
  const materials = (priced?.lines || []).filter(l => l.product).map(l => `${l.qty} × ${l.product.name}`);
  const inclusions = [
    `${take.posts.count} ${take.post.label}s at ${take.posts.spacingMm}mm centres, ${(take.posts.lengthMm / 1000).toFixed(1)}m long, set ${take.posts.embedMm}mm into the ground and concreted`,
    `${take.rails.courses} rows of ${take.spec.rail.label.replace(/ rail$/, '')} rails behind the posts, screwed with ${take.spec.components.screw.label.toLowerCase()}`,
    `Filter cloth behind the wall and a ${take.spec.components.drain.label} along the bottom`,
    `Drainage metal ${take.drainage.depthMm}mm deep behind the wall, up to the top rail, with ${take.drainage.topsoilMm}mm of topsoil over it`,
    'Removing our offcuts',
  ];
  const exclusions = ['Removing spoil from site unless listed', 'Underground services not marked before we dig'];
  if (take.consent) exclusions.unshift('Council consent and an engineered design, which this wall may need');
  return {
    main: `Supply and build a ${take.lengthM}m long timber pole retaining wall, ${take.heightMm}mm high, using the following materials:`,
    materials,
    inclusions,
    exclusions,
  };
}

// ── The extras, each its own line ───────────────────────────────────────────

function rateOrProduct({ cfg, products, qty, key, label, wording }) {
  if (!(qty > 0)) return null;
  const own = productExtra({ productId: cfg.productId, products, qty, key });
  if (own) return { ...own, mediaProductId: own.product.id, unpriced: own.exGst <= 0, wording };
  return {
    labour: [{ label, quantity: r2(qty), charge: Math.round((cfg.perM2 || 0) * 100), cost: Math.round((cfg.costPerM2 || 0) * 100) }],
    lines: [],
    exGst: Math.round((cfg.perM2 || 0) * 100 * qty),
    wording,
    unpriced: !(cfg.perM2 > 0),
  };
}

export function wallDemolishLine({ m2, spec, products = [] }) {
  return rateOrProduct({
    cfg: readWallSpec(spec).demolition, products, qty: m2, key: 'demolish',
    label: 'Demolish and remove the existing retaining wall',
    wording: {
      main: `Demolish and remove the existing retaining wall, about ${r2(m2)}m² of wall face.`,
      inclusions: ['Old posts pulled or cut below ground level'],
      exclusions: [],
    },
  });
}

export function wallBins({ m2, spec }) {
  if (!(m2 > 0)) return null;
  const { wastePerM2, bins } = readWallSpec(spec).disposal;
  if (!bins.length) return null;
  const volume = r2(m2 * wastePerM2);
  const fits = bins.find(b => b.m3 >= volume);
  if (fits) return { bin: fits, count: 1, volume };
  const biggest = bins[bins.length - 1];
  return { bin: biggest, count: Math.ceil(volume / biggest.m3), volume };
}

export function wallDisposalLine({ m2, spec, products = [] }) {
  const pick = wallBins({ m2, spec });
  if (!pick) return null;
  const { bin, count, volume } = pick;
  const product = bin.productId ? products.find(p => p.id === bin.productId) : null;
  const name = `${bin.m3}m³ skip bin`;
  const lines = product ? [{ key: 'bin', label: product.name, qty: count, product, unitPrice: product.unit_price || 0, total: (product.unit_price || 0) * count }] : [];
  const labour = product ? [] : [{ label: name, quantity: count, charge: Math.round(bin.price * 100), cost: Math.round(bin.cost * 100) }];
  const exGst = product ? (product.unit_price || 0) * count : Math.round(bin.price * 100) * count;
  return {
    lines, labour, exGst, name, count, volume, bin, mediaProductId: product?.id || null,
    wording: {
      main: `Supply ${count === 1 ? 'a' : count} ${name}${count === 1 ? '' : 's'} and dispose of the old retaining wall (about ${volume}m³ of waste).`,
      inclusions: ['Skip bin delivery and collection', 'Disposal fees for the old wall'],
      exclusions: [],
    },
    unpriced: exGst <= 0,
  };
}

export function wallPaintLine({ m2, spec, products = [] }) {
  return rateOrProduct({
    cfg: readWallSpec(spec).painting, products, qty: m2, key: 'paint',
    label: 'Paint or stain the retaining wall',
    wording: {
      main: `Paint or stain the face of the new retaining wall (${r2(m2)}m²).`,
      inclusions: ['Two coats'],
      exclusions: ['Colour is the customer\'s choice, confirmed before we start'],
    },
  });
}

export function wallSculptLine({ m2, spec, products = [] }) {
  return rateOrProduct({
    cfg: readWallSpec(spec).sculpting, products, qty: m2, key: 'sculpt',
    label: 'Land sculpting',
    wording: {
      main: `Land sculpting: shape and level about ${r2(m2)}m² of ground around the new wall.`,
      inclusions: ['Shaping the ground to finished levels'],
      exclusions: ['Removing spoil from site unless listed'],
    },
  });
}

export function wallLawnLine({ m2, spec, products = [] }) {
  return rateOrProduct({
    cfg: readWallSpec(spec).lawn, products, qty: m2, key: 'lawn',
    label: 'Sow new lawn seed',
    wording: {
      main: `Prepare and sow new lawn seed over about ${r2(m2)}m².`,
      inclusions: ['Seed bed preparation, seed and starter fertiliser'],
      exclusions: ['Watering and mowing once it is sown'],
    },
  });
}
