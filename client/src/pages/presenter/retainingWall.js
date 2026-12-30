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
//   runs    a wall is one or more straight runs: an L, a U, a wall with a
//           return at each end. Each run has its own height at each end, so
//           a run can slope or step down. Runs drawn joined share the post
//           at the corner.
//   posts   in the ground along each run, at so many mm centres by how high
//           the run is (Kyle, 31/12/2026: 1.2m up to 1m high, 1.0m over).
//           Which post follows the run's height: 125x125 square up to 750mm,
//           150 SED poles to 1.2m, 200 SED poles to 1.5m. Each post goes into
//           the ground so far for every mm it stands out of it, and is bought
//           in the shortest stock length that covers both, post by post, so
//           posts on a sloping run get shorter as it does.
//   rails   150x50 laid one above another behind the posts, from the ground
//           to the top of the wall, each screwed to every post it crosses.
//           Bought in 4.8m and 6m lengths, whichever mix wastes least; a
//           joint always lands on a post.
//   drainage filter cloth up the back of the wall, a Nova coil drain along
//           the bottom, drainage metal behind the wall from the bottom up to
//           the underside of the top rail, and topsoil over the metal.
//   cap     optional (Kyle, 31/12/2026): a top cap wide enough to cover the
//           post and the rail behind it, 200x50 on 125 square posts and
//           290x45 on SED poles.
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
export const SPEC_VERSION = 2;
export const DEFAULT_WALL_SPEC = {
  version: SPEC_VERSION,
  posts: [
    {
      key: 'sq125', label: '125 x 125 square post', short: '125 SQ', shape: 'square', sizeMm: 125, upToMm: 750,
      lengths: [
        { mm: 1500, code: '0276405', productId: null }, { mm: 1800, code: '0276408', productId: null },
        { mm: 2100, code: '0276411', productId: null }, { mm: 2400, code: '0276414', productId: null },
        { mm: 2700, code: '0276417', productId: null }, { mm: 3000, code: '0276420', productId: null },
        { mm: 3600, code: '0276423', productId: null },
      ],
    },
    {
      key: 'sed150', label: '150 SED pole', short: '150 SED', shape: 'round', sizeMm: 150, upToMm: 1200,
      lengths: [
        { mm: 1800, code: '0210187', productId: null }, { mm: 2400, code: '0210190', productId: null },
        { mm: 2700, code: '0210196', productId: null }, { mm: 3000, code: '0210206', productId: null },
        { mm: 3600, code: '0210208', productId: null },
      ],
    },
    {
      key: 'sed200', label: '200 SED pole', short: '200 SED', shape: 'round', sizeMm: 200, upToMm: 1500,
      lengths: [
        { mm: 1800, code: '0210302', productId: null }, { mm: 2400, code: '0210312', productId: null },
        { mm: 2700, code: '0210318', productId: null }, { mm: 3000, code: '0210321', productId: null },
        { mm: 3600, code: '0210326', productId: null },
      ],
    },
  ],
  // Post centres by how high the run is, the first that covers it.
  spacing: [{ upToMm: 1000, mm: 1200 }, { upToMm: 1500, mm: 1000 }],
  // Top caps: each covers the posts listed, cut from its lengths.
  caps: [
    { key: 'cap200', label: '200 x 50 top cap', widthMm: 200, thickMm: 50, posts: ['sq125'],
      lengths: [{ mm: 4800, productId: null }, { mm: 6000, productId: null }] },
    { key: 'cap290', label: '290 x 45 top cap', widthMm: 290, thickMm: 45, posts: ['sed150', 'sed200'],
      lengths: [{ mm: 4800, productId: null }, { mm: 6000, productId: null }] },
  ],
  rules: {
    embedPerHeight: 1,          // mm in the ground for every mm out of it: 1 × the height (Kyle, 31/12/2026)
    minEmbedMm: 600,
    consentOverMm: 1500,
    railDepthMm: 150,         // each rail covers this much of the wall's height
    railThickMm: 50,
    screwsPerRailPerPost: 2,
    concreteBagsPerPost: 2,
    drainageDepthMm: 400,     // the drainage metal, from the back of the wall
    topsoilMm: 150,
    // A slope cut back behind the wall: the face left at the back is battered
    // back this far across for each unit up, to tie into the slope (1:1).
    batterRatio: 1,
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
    perCapMetre: 0, costPerCapMetre: 0,       // each metre of top cap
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
  // Digging out behind the wall for the drainage, and taking that spoil away
  // (Kyle, 31/12/2026): the wall's face area × the drainage depth, in m³.
  excavation: { perM3: 0, costPerM3: 0, productId: null },
  spoil: { perM3: 0, costPerM3: 0, productId: null },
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

function readM3Rate(v, d) {
  const o = v && typeof v === 'object' ? v : {};
  return { perM3: num(o.perM3, d.perM3), costPerM3: num(o.costPerM3, d.costPerM3), productId: o.productId || null };
}

/** The stored setup, filled out with the starting figures for anything missing. */
export function readWallSpec(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const D = DEFAULT_WALL_SPEC;
  // Saved before Kyle's 31/12/2026 heights: the three posts he set up move
  // to the new breaks (750, 1200, 1500mm), keeping their lengths and products.
  const old = !(Number(s.version) >= SPEC_VERSION);
  const posts = (Array.isArray(s.posts) && s.posts.length ? s.posts : D.posts).map((p, i) => {
    const d = D.posts.find(x => x.key === p?.key) || D.posts[Math.min(i, D.posts.length - 1)];
    const fresh = old && D.posts.some(x => x.key === p?.key);
    return {
      key: String(p?.key || `post-${i}`),
      label: String(p?.label ?? d.label),
      short: String(p?.short ?? d.short ?? p?.label ?? ''),
      shape: p?.shape === 'square' || p?.shape === 'round' ? p.shape : d.shape,
      sizeMm: pos(p?.sizeMm, d.sizeMm),
      upToMm: fresh ? d.upToMm : pos(p?.upToMm, d.upToMm),
      // The install photo for walls on this post (Kyle, 31/12/2026): the
      // quote line's thumbnail, kept on a product of its own like the fence's.
      mediaProductId: p?.mediaProductId || null,
      hasPhoto: !!p?.hasPhoto,
      lengths: readLengths(p?.lengths, d.lengths),
    };
  }).sort((a, b) => a.upToMm - b.upToMm);
  const rules = {};
  for (const [k, v] of Object.entries(D.rules)) rules[k] = num(s.rules?.[k], v);
  for (const k of ['embedPerHeight', 'railDepthMm', 'consentOverMm']) if (!(rules[k] > 0)) rules[k] = D.rules[k];
  // Saved before Kyle set 1 × the height: the old starting figure moves too.
  if (old && rules.embedPerHeight === 1.4) rules.embedPerHeight = D.rules.embedPerHeight;
  const components = {};
  for (const [k, v] of Object.entries(D.components)) components[k] = { ...v, ...(s.components?.[k] || {}), label: s.components?.[k]?.label || v.label };
  const labour = {};
  for (const [k, v] of Object.entries(D.labour)) labour[k] = num(s.labour?.[k], v);
  const bins = (Array.isArray(s.disposal?.bins) ? s.disposal.bins : D.disposal.bins)
    .map((b, i) => ({ id: String(b?.id || `bin-${i}`), m3: num(b?.m3, 0), price: num(b?.price, 0), cost: num(b?.cost, 0), productId: b?.productId || null }))
    .filter(b => b.m3 > 0).sort((a, b) => a.m3 - b.m3);
  const spacing = (Array.isArray(s.spacing) && s.spacing.length ? s.spacing : D.spacing)
    .map(x => ({ upToMm: pos(x?.upToMm, 1500), mm: pos(x?.mm, 1000) })).sort((a, b) => a.upToMm - b.upToMm);
  const caps = (Array.isArray(s.caps) && s.caps.length ? s.caps : D.caps).map((c, i) => {
    const d = D.caps.find(x => x.key === c?.key) || D.caps[Math.min(i, D.caps.length - 1)];
    return {
      key: String(c?.key || `cap-${i}`),
      label: String(c?.label ?? d.label),
      widthMm: pos(c?.widthMm, d.widthMm),
      thickMm: pos(c?.thickMm, d.thickMm),
      posts: Array.isArray(c?.posts) ? c.posts.map(String) : d.posts,
      lengths: readLengths(c?.lengths, d.lengths),
    };
  });
  return {
    version: SPEC_VERSION,
    posts,
    spacing,
    caps,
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
    excavation: readM3Rate(s.excavation, D.excavation),
    spoil: readM3Rate(s.spoil, D.spoil),
  };
}

/** Post centres for a run this high. */
export function spacingFor(spec, heightMm) {
  const s = readWallSpec(spec);
  return (s.spacing.find(x => heightMm <= x.upToMm) || s.spacing[s.spacing.length - 1]).mm;
}

/** The top cap for a post: the one listing it, else the widest. */
export function capFor(spec, post) {
  const s = readWallSpec(spec);
  return s.caps.find(c => c.posts.includes(post.key)) || [...s.caps].sort((a, b) => b.widthMm - a.widthMm)[0] || null;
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

/** Whether what's above the wall pushes on it: a slope cut back doesn't. */
export const wallSurcharged = (surcharge, slopeCut = false) => !!surcharge && surcharge !== 'none' && !(surcharge === 'slope' && slopeCut);

export const CONSENT_WARNING = 'This looks like it may require council consent and an engineered design plan.';

/**
 * Pieces cut so every joint lands on a post: whole bays grouped up to `b` at
 * a time, never longer than the longest stock length (a single bay longer
 * than that is its own piece, joined over a post by the cutting list).
 */
function groupBays(bays, b, longest) {
  const pieces = [];
  let cur = 0; let n = 0;
  for (const len of bays) {
    if (n && (n >= b || cur + len > longest + 0.5)) { pieces.push(cur); cur = 0; n = 0; }
    cur += len; n += 1;
  }
  if (n) pieces.push(cur);
  return pieces;
}

/**
 * Timber cut from stock with the least waste: every way of grouping whole
 * bays into a piece is tried, and offcuts of one piece go to others where
 * they fit. `segments` is a list of runs of bay lengths (mm), each one
 * continuous length of rail or cap.
 */
export function cutSegments(segments, stock) {
  const longest = Math.max(0, ...stock.map(l => l.mm));
  const segs = segments.filter(sg => sg.length);
  if (!segs.length) return { ...cutFromStock([], stock), baysEach: 0, pieces: [] };
  const maxBays = Math.max(1, ...segs.map(sg => sg.length));
  let best = null;
  for (let b = Math.min(maxBays, 12); b >= 1; b--) {
    const pieces = segs.flatMap(sg => groupBays(sg, b, longest || Infinity));
    const cut = cutFromStock(pieces, stock);
    if (!best || cut.wasteMm < best.wasteMm - 0.5 || (Math.abs(cut.wasteMm - best.wasteMm) <= 0.5 && cut.lengths < best.lengths)) {
      best = { ...cut, baysEach: b, pieces };
    }
  }
  return best;
}

/** One wall run of one length, for the old single-run callers and tests. */
export function railCut({ lengthMm, spacingMm, courses, stock }) {
  const bays = Math.max(1, Math.ceil(lengthMm / spacingMm - 1e-9));
  const bay = lengthMm / bays;
  return cutSegments(Array.from({ length: courses }, () => Array.from({ length: bays }, () => bay)), stock);
}

const bigger = (spec, a, b) => (spec.posts.indexOf(a) >= spec.posts.indexOf(b) ? a : b);

/**
 * The dig-out for a slope cut back, per run, in m³. The ground rises evenly
 * from the top of the wall: `riseMm` above it at the run's height back.
 * Cut flat to that distance: a wedge, ½ × back × rise. The face left at the
 * back, `rise` high, battered back at `batter` across for 1 up until it
 * meets the slope, which keeps rising: a triangle, ½ × rise × how far back
 * the batter meets the slope.
 */
export function cutBackVolume({ plan, riseMm, batter = 1 }) {
  const rise = riseMm / 1000;
  let flat = 0; let bat = 0; let steep = false;
  for (const r of plan) {
    const back = (r.startMm + r.endMm) / 2 / 1000;
    if (!(back > 0)) continue;
    flat += 0.5 * back * rise * r.lengthM;
    const slope = rise / back;          // up for 1 across
    const up = batter > 0 ? 1 / batter : Infinity;
    let reach;                          // across, from the back of the cut to where the batter meets the slope
    if (up > slope * 1.05) reach = rise / (up - slope);
    else { reach = rise * batter; steep = true; }
    bat += 0.5 * rise * reach * r.lengthM;
  }
  return { flatM3: r3(flat), batterM3: r3(bat), m3: r3(flat + bat), riseMm, steep };
}

/** Runs as the calculator is given them: { lengthM, startMm, endMm, line }. */
export function readRuns(runs) {
  return (Array.isArray(runs) ? runs : []).map((r, i) => {
    const startMm = Math.max(0, Math.round(Number(r?.startMm) || 0));
    const endMm = r?.endMm === undefined || r?.endMm === null || r?.endMm === '' ? startMm : Math.max(0, Math.round(Number(r.endMm) || 0));
    return { n: i + 1, lengthM: r2(Number(r?.lengthM) || 0), startMm, endMm, line: Number.isFinite(Number(r?.line)) ? Number(r.line) : 0 };
  }).filter(r => r.lengthM > 0 && Math.max(r.startMm, r.endMm) > 0);
}

/**
 * The take-off: everything the wall needs, from its runs.
 * runs: [{ lengthM, startMm, endMm, line }]: runs on the same line, one after
 * another, are joined at a corner and share its post. postKey: one post for
 * every run in place of the one each run's height calls for. cap: true for
 * a top cap.
 */
export function wallTakeOff({ runs: given, surcharge = 'none', slopeCut = false, cutRiseMm = 0, cap = false, spec: stored, products = [], postKey = null }) {
  const spec = readWallSpec(stored);
  const runs = readRuns(given);
  if (!runs.length) return null;
  const R = spec.rules;
  const forced = postKey ? spec.posts.find(p => p.key === postKey) || null : null;

  const posts = [];
  const plan = runs.map((r, i) => {
    const maxMm = Math.max(r.startMm, r.endMm);
    const minMm = Math.min(r.startMm, r.endMm);
    const post = forced || postFor(spec, maxMm);
    const lengthMm = Math.round(r.lengthM * 1000);
    const setMm = spacingFor(spec, maxMm);
    const bays = Math.max(1, Math.ceil(lengthMm / setMm - 1e-9));
    const bayMm = lengthMm / bays;
    const at = t => r.startMm + (r.endMm - r.startMm) * (t / bays);
    const joined = i > 0 && runs[i - 1].line === r.line;
    const mine = [];
    for (let t = 0; t <= bays; t++) {
      const h = Math.round(at(t));
      if (t === 0 && joined) {
        // The corner post is the last run's: as tall and as big as either needs.
        const corner = posts[posts.length - 1];
        corner.heightMm = Math.max(corner.heightMm, h);
        corner.post = bigger(spec, corner.post, post);
        corner.corner = true;
        mine.push(corner);
        continue;
      }
      const p = { run: r.n, heightMm: h, post, corner: false };
      posts.push(p);
      mine.push(p);
    }
    const bayList = Array.from({ length: bays }, (_, t) => ({ lengthMm: bayMm, h0: at(t), h1: at(t + 1) }));
    const faceM2 = r.lengthM * (r.startMm + r.endMm) / 2 / 1000;
    const metalHeight = h => Math.max(0, h - R.railDepthMm);
    const metalM3 = r.lengthM * ((metalHeight(r.startMm) + metalHeight(r.endMm)) / 2 / 1000) * (R.drainageDepthMm / 1000);
    return { ...r, maxMm, minMm, post, lengthMm, spacingMm: Math.round(bayMm), setSpacingMm: setMm, bays: bayList, posts: mine,
      courses: Math.ceil(maxMm / R.railDepthMm - 1e-9), faceM2, metalM3, joined };
  });

  // Each post's length, as tall as it is where it stands.
  for (const p of posts) Object.assign(p, postLengthFor({ post: p.post, heightMm: p.heightMm, rules: R }));
  const groups = new Map();
  for (const p of posts) {
    const k = `${p.post.key}-${p.lengthMm}`;
    const g = groups.get(k) || { post: p.post, lengthMm: p.lengthMm, stock: p.stock, count: 0 };
    g.count += 1; groups.set(k, g);
  }
  const postGroups = [...groups.values()].sort((a, b) => spec.posts.indexOf(b.post) - spec.posts.indexOf(a.post) || b.lengthMm - a.lengthMm);

  // Rails: in each bay, as many rows as its taller end needs; a row runs on
  // through the bays that have it, and stops at a corner.
  const railSegs = [];
  let railMm = 0;
  let screws = 0;
  for (const r of plan) {
    const rows = r.bays.map(b => Math.ceil(Math.max(b.h0, b.h1) / R.railDepthMm - 1e-9));
    for (let k = 0; k < r.courses; k++) {
      let seg = [];
      const close = () => { if (seg.length) { railSegs.push(seg); railMm += seg.reduce((t, x) => t + x, 0); screws += (seg.length + 1) * R.screwsPerRailPerPost; } seg = []; };
      r.bays.forEach((b, j) => { if (rows[j] > k) seg.push(b.lengthMm); else close(); });
      close();
    }
  }
  const stockOf = list => list.map(l => ({ mm: l.mm, productId: l.productId,
    price: (l.productId ? products.find(p => p.id === l.productId)?.unit_price : 0) || 0 }));
  const railCutBest = cutSegments(railSegs, stockOf(spec.rail.lengths));
  const boughtOf = cut => cut.byLength.reduce((t, l) => t + l.mm * l.count, 0);
  const railBought = boughtOf(railCutBest);

  // The top cap, run by run, by the post the run has.
  const caps = [];
  if (cap) {
    const byCap = new Map();
    for (const r of plan) {
      const c = capFor(spec, r.post);
      if (!c) continue;
      const e = byCap.get(c.key) || { cap: c, segs: [], mm: 0, runs: [] };
      e.segs.push(r.bays.map(b => b.lengthMm)); e.mm += r.lengthMm; e.runs.push(r.n);
      byCap.set(c.key, e);
    }
    for (const e of byCap.values()) {
      const cut = cutSegments(e.segs, stockOf(e.cap.lengths));
      const bought = boughtOf(cut);
      caps.push({ ...e, metres: r2(e.mm / 1000), cut, usedShare: bought ? e.mm / bought : 1 });
    }
    for (const r of plan) r.cap = capFor(spec, r.post);
  }

  const lengthM = r2(runs.reduce((t, r) => t + r.lengthM, 0));
  const faceM2 = r2(plan.reduce((t, r) => t + r.faceM2, 0));
  const maxMm = Math.max(...plan.map(r => r.maxMm));
  const metalM3 = r3(plan.reduce((t, r) => t + r.metalM3, 0));
  const topsoilM3 = r3(lengthM * (R.topsoilMm / 1000) * (R.drainageDepthMm / 1000));

  const warnings = [];
  // A steep slope cut back flat behind the wall for its height no longer
  // pushes on it (Kyle, 31/12/2026), so it isn't a reason for consent.
  const consent = maxMm > R.consentOverMm || wallSurcharged(surcharge, slopeCut);
  if (consent) warnings.push(CONSENT_WARNING);
  const tooShort = posts.filter(p => p.tooShort);
  if (tooShort.length) {
    const p = tooShort.reduce((a, b) => (b.needMm > a.needMm ? b : a));
    warnings.push(`${tooShort.length === 1 ? 'A post' : `${tooShort.length} posts`} need${tooShort.length === 1 ? 's' : ''} to be up to ${p.needMm}mm long, longer than any ${p.post.label} set up. Priced at ${p.lengthMm}mm: check it.`);
  }
  const over = plan.filter(r => r.maxMm > r.post.upToMm);
  if (over.length) warnings.push(`${over[0].post.label}s are set up for walls up to ${over[0].post.upToMm}mm.`);

  // A slope cut back (Kyle, 31/12/2026): dug flat behind each run back as
  // far as the run is high, then the face left at the back battered back to
  // tie into the slope. Both go on the excavation and spoil allowance.
  const cutBack = surcharge === 'slope' && slopeCut && cutRiseMm > 0 ? cutBackVolume({ plan, riseMm: cutRiseMm, batter: R.batterRatio }) : null;
  if (cutBack?.steep) warnings.push('The slope behind is steeper than the batter set up, so the cut-back can\u2019t tie into it as drawn. Check the dig-out on site.');

  const tallest = posts.reduce((a, b) => (b.heightMm > a.heightMm ? b : a));
  return {
    runs: plan, lengthM, faceM2, maxMm, minMm: Math.min(...plan.map(r => r.minMm)), heightMm: maxMm, surcharge, slopeCut: !!slopeCut, consent, cap: !!cap,
    post: tallest.post, tallest,
    postChoice: spec.posts.map(p => ({ key: p.key, label: p.label, upToMm: p.upToMm })),
    posts: { count: posts.length, list: posts, groups: postGroups, corners: posts.filter(p => p.corner).length },
    rails: { courses: Math.max(...plan.map(r => r.courses)), metres: r2(railMm / 1000), cut: railCutBest, usedShare: railBought ? railMm / railBought : 1 },
    caps,
    screws, concreteBags: posts.length * R.concreteBagsPerPost,
    drainage: { clothM2: faceM2, drainM: lengthM, metalM3, topsoilM3, depthMm: R.drainageDepthMm, topsoilMm: R.topsoilMm },
    cutBack,
    drainDigM3: r3(faceM2 * (R.drainageDepthMm / 1000)),
    excavationM3: r3(faceM2 * (R.drainageDepthMm / 1000) + (cutBack ? cutBack.m3 : 0)),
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
  for (const g of take.posts.groups) {
    lines.push({
      key: `posts-${g.post.key}-${g.lengthMm}`, label: `${g.post.label}, ${(g.lengthMm / 1000).toFixed(1)}m`, qty: g.count, order: g.count, unit: 'posts',
      product: productForLength(g.stock || g.post.lengths[g.post.lengths.length - 1], products),
    });
  }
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
  for (const c of take.caps) {
    for (const l of c.cut.byLength) {
      const stockLen = c.cap.lengths.find(x => x.mm === l.mm);
      lines.push({
        key: `cap-${c.cap.key}-${l.mm}`, label: `${c.cap.label}, ${(l.mm / 1000).toFixed(1)}m lengths`,
        qty: r3(l.count * c.usedShare), order: l.count, unit: 'lengths', product: find(stockLen?.productId),
      });
    }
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
  const capM = r2(take.caps.reduce((t, c) => t + c.metres, 0));
  const labour = [
    { label: 'Dig, set and concrete the posts', quantity: take.posts.count, charge: cents(L.perPost), cost: cents(L.costPerPost) },
    { label: 'Cut and screw on the rails', quantity: take.rails.metres, charge: cents(L.perRailMetre), cost: cents(L.costPerRailMetre) },
    { label: 'Filter cloth, drain coil, drainage metal and topsoil', quantity: take.lengthM, charge: cents(L.perDrainMetre), cost: cents(L.costPerDrainMetre) },
    { label: 'Fit the top cap', quantity: capM, charge: cents(L.perCapMetre), cost: cents(L.costPerCapMetre) },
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

/**
 * The product the quote line shows: the install photo for the wall's biggest
 * post, else the picture picked for every wall, else the biggest post.
 */
export function wallLineProduct({ priced, take = null, spec, products = [] }) {
  const s = readWallSpec(spec);
  const big = take ? [...take.runs].sort((a, b) => s.posts.findIndex(p => p.key === b.post.key) - s.posts.findIndex(p => p.key === a.post.key))[0] : null;
  const own = big ? s.posts.find(p => p.key === big.post.key)?.mediaProductId : null;
  if (own) return products.find(x => x.id === own) || { id: own };
  if (s.mediaProductId) {
    const p = products.find(x => x.id === s.mediaProductId);
    if (p) return p;
  }
  return (priced?.lines || []).find(l => l.key.startsWith('posts-') && l.product)?.product || null;
}

/** "1200mm" or "1200 to 600mm". */
export const heightWords = (a, b) => (a === b ? `${a}mm` : `${a} to ${b}mm`);

/** How the wall reads on the quote. */
export function wallWording({ take, priced }) {
  if (!take) return null;
  const materials = (priced?.lines || []).filter(l => l.product).map(l => `${l.qty} × ${l.product.name}`);
  const S = take.spec;
  const postWords = take.posts.groups.map(g => `${g.count} × ${g.post.label} ${(g.lengthMm / 1000).toFixed(1)}m`).join(', ');
  const spacings = [...new Set(take.runs.map(r => r.setSpacingMm))].sort((a, b) => b - a).map(x => `${x}mm`).join(' or ');
  const inclusions = [
    `${postWords}, at up to ${spacings} centres, set ${S.rules.embedPerHeight} × the wall height into the ground (at least ${S.rules.minEmbedMm}mm) and concreted`,
    `${S.rail.label.replace(/ rail$/, '')} rails behind the posts, screwed with ${S.components.screw.label.toLowerCase()}`,
    ...(take.caps.length ? [`${take.caps.map(c => c.cap.label).join(' and ')} along the top`] : []),
    `Filter cloth behind the wall and a ${S.components.drain.label} along the bottom`,
    `Drainage metal ${take.drainage.depthMm}mm deep behind the wall, up to the top rail, with ${take.drainage.topsoilMm}mm of topsoil over it`,
    'Removing our offcuts',
  ];
  const exclusions = ['Removing spoil from site unless listed', 'Underground services not marked before we dig'];
  if (take.consent) exclusions.unshift('Council consent and an engineered design, which this wall may need');
  const runs = take.runs.length === 1
    ? `${take.lengthM}m long, ${heightWords(take.runs[0].startMm, take.runs[0].endMm)} high`
    : `${take.lengthM}m long in ${take.runs.length} runs (${take.runs.map(r => `${r.lengthM}m at ${heightWords(r.startMm, r.endMm)}`).join(', ')})`;
  return {
    main: `Supply and build a timber pole retaining wall, ${runs}, using the following materials:`,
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

function m3Line({ cfg, products, qty, key, label, wording }) {
  if (!(qty > 0)) return null;
  const own = productExtra({ productId: cfg.productId, products, qty, key });
  if (own) return { ...own, mediaProductId: own.product.id, unpriced: own.exGst <= 0, wording };
  return {
    labour: [{ label, quantity: r3(qty), charge: Math.round((cfg.perM3 || 0) * 100), cost: Math.round((cfg.costPerM3 || 0) * 100) }],
    lines: [],
    exGst: Math.round((cfg.perM3 || 0) * 100 * qty),
    wording,
    unpriced: !(cfg.perM3 > 0),
  };
}

/** Digging out behind the wall for the coil drain and drainage metal. */
export function wallExcavationLine({ m3, cutBack = null, spec, products = [] }) {
  const s = readWallSpec(spec);
  return m3Line({
    cfg: s.excavation, products, qty: m3, key: 'excavate',
    label: cutBack ? 'Dig out behind the wall for the drainage, and cut back the slope' : 'Dig out behind the wall for the drainage',
    wording: {
      main: cutBack
        ? `Excavate about ${r3(m3)}m³ of spoil behind the wall: ${s.rules.drainageDepthMm}mm deep for the coil drain and drainage metal, and cutting the slope back flat behind the wall as far as it is high, battered back to tie into the slope (about ${cutBack.m3}m³ of it).`
        : `Excavate about ${r3(m3)}m³ of spoil behind the wall, ${s.rules.drainageDepthMm}mm deep, for the coil drain and drainage metal.`,
      inclusions: [],
      exclusions: [],
    },
  });
}

/** Taking that spoil away. */
export function wallSpoilLine({ m3, spec, products = [] }) {
  return m3Line({
    cfg: readWallSpec(spec).spoil, products, qty: m3, key: 'spoil',
    label: 'Remove the spoil from site',
    wording: {
      main: `Remove about ${r3(m3)}m³ of excavated spoil from site.`,
      inclusions: ['Cartage and tip fees for the spoil'],
      exclusions: [],
    },
  });
}
