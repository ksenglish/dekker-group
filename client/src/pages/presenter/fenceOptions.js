// The interactive side of the Fence calculator (Kyle, 28/12/2026): the price
// as it stands while the questions are still being answered, good / better /
// best side by side, and the colours. Shared by the calculator in the Sales
// Presenter and the one customers use online.
//
// Nothing here prices anything its own way: it fills in what hasn't been
// answered yet with the plainest choice and hands it to the same take-offs
// the calculator uses (palingFence.js).
import {
  readSpec, takeOff, priceUp, styleTakeOff, priceStyle, modelTakeOff, priceModel, modelFinishes,
} from './palingFence.js';

// Stains for timber and powder coats for metal. A guide on the drawing, and
// named on the quote; Presenter Setup can replace either list (spec.colours).
export const STAINS = [
  { name: 'Natural', hex: null },
  { name: 'Kwila', hex: '#8a4b2a' },
  { name: 'Cedar', hex: '#b5652e' },
  { name: 'Walnut', hex: '#5c3a21' },
  { name: 'Grey', hex: '#8a8d8f' },
  { name: 'Charcoal', hex: '#333333' },
];
export const POWDER_COATS = [
  { name: 'Black', hex: '#1f1f1f' },
  { name: 'Dark grey', hex: '#3c3f41' },
  { name: 'Mid grey', hex: '#7d7f7d' },
  { name: 'Bronze', hex: '#4a3b2c' },
  { name: 'White', hex: '#f3f3f0' },
];

export function coloursFor(kind, spec) {
  const own = spec?.colours?.[kind === 'timber' ? 'stains' : 'powderCoats'];
  const list = Array.isArray(own) && own.length ? own : (kind === 'timber' ? STAINS : POWDER_COATS);
  return list.filter(c => c && c.name).map(c => ({ name: String(c.name), hex: /^#[0-9a-f]{6}$/i.test(c.hex || '') ? c.hex : null }));
}

/** A model's colour name (from the Price List) as something to draw with. */
export function finishColour(finish) {
  const f = String(finish || '').toLowerCase();
  if (!f || f === 'standard') return null;
  const known = [
    [/black|ebony|night/, '#1f1f1f'], [/charcoal|ironsand|dark grey|graphite/, '#3c3f41'],
    [/white|pearl|snow/, '#f3f3f0'], [/bronze|brown/, '#4a3b2c'], [/silver|aluminium|mill/, '#c0c4c8'],
    [/grey|gray|slate|monument|basalt/, '#7d7f7d'], [/green|forest/, '#3f5b3a'], [/sand|beige|stone/, '#c9b99a'],
  ];
  for (const [re, hex] of known) if (re.test(f)) return { name: finish, hex };
  return null;
}

// The nearest height there is, for an answer that isn't on this fence's list.
const nearest = (list, mm) => (list.length
  ? list.reduce((b, h) => (Math.abs(h - mm) < Math.abs(b - mm) ? h : b), list[0]) : mm);

/**
 * A take-off and price from answers that may not all be in yet, or null
 * until there's a length and a style. Unanswered: the height is 1.8m (or the
 * nearest there is), palings, no cap, standard panels, butted, rails on the
 * face of the posts, no gateways; battens or slats at the first gap, nailed.
 */
export function planFor(a, { spec: rawSpec, products, catalogue }) {
  const spec = readSpec(rawSpec);
  const runs = (a.runs || []).map(Number).filter(m => m > 0);
  if (!runs.length || !a.style) return null;
  const openings = Number(a.gates) || 0;
  const openingWidthMm = openings ? Math.round((Number(a.gateWidth) || 0.9) * 1000) : 0;
  if (a.style === 'timber') {
    const heightMm = nearest(spec.heights.map(h => h.mm), Number(a.height) || 1800);
    const plan = takeOff({ runs, heightMm, spec, openings, openingWidthMm,
      cap: a.cap || 'none', layout: a.layout || 'standard', gap: a.gap || 'butted',
      cladding: a.cladding || 'paling', cladGap: a.cladGap ?? null, fixing: a.fixing || 'nails', railFix: a.railFix || 'face' });
    return { plan, total: priceUp({ plan, spec, products }), heightMm };
  }
  const model = a.model && a.model !== 'parts' ? catalogue?.models?.find(m => m.range === a.model) : null;
  if (model) {
    const heightMm = nearest(model.heights, Number(a.height) || 1800);
    const finishes = modelFinishes(model, heightMm);
    const finish = a.finish && finishes.includes(a.finish) ? a.finish : (finishes[0] || null);
    const plan = modelTakeOff({ catalogue, range: model.range, heightMm, finish, runs, openings, openingWidthMm, styleKey: a.style, spec });
    if (!plan) return null;
    return { plan, total: priceModel({ plan, spec, products }), heightMm };
  }
  const st = spec.styles[a.style];
  if (!st) return null;
  const heightMm = nearest((st.heights || []).map(h => h.mm), Number(a.height) || 1800);
  const plan = styleTakeOff({ runs, heightMm, spec, openings, openingWidthMm, styleKey: a.style });
  return { plan, total: priceStyle({ plan, spec, products }), heightMm };
}

/**
 * Good / better / best on the same runs and height: a plain paling fence, one
 * with the 65 x 35 grooved cap, and aluminium (the first Urban Group model
 * that comes in that height, else aluminium off its parts in Setup).
 * Presenter Setup can name its own three (spec.compare: [{ label, picks }]).
 */
export function compareOptions(a, ctx) {
  const spec = readSpec(ctx.spec);
  const base = { runs: a.runs, height: a.height || 1800, gates: a.gates, gateWidth: a.gateWidth };
  let picks;
  if (Array.isArray(ctx.spec?.compare) && ctx.spec.compare.length === 3) {
    picks = ctx.spec.compare.map(c => ({ label: String(c.label || ''), name: String(c.name || c.label || ''), answers: { ...c.picks } }));
  } else {
    const h = Number(base.height);
    const alu = ctx.catalogue?.models?.find(m => m.sub !== 'Gates' && /alum/i.test(`${m.range} ${m.sub || ''}`) && m.heights.includes(h))
      || ctx.catalogue?.models?.find(m => m.heights.includes(h));
    picks = [
      { label: 'Good', name: 'Timber paling, no cap', answers: { style: 'timber', cladding: 'paling', cap: 'none', layout: 'standard', gap: 'butted', railFix: 'face' } },
      { label: 'Better', name: 'Timber paling, grooved top cap', answers: { style: 'timber', cladding: 'paling', cap: 'grooved', layout: 'standard', gap: 'butted', railFix: 'face' } },
      alu
        ? { label: 'Best', name: `${alu.range} aluminium`, answers: { style: 'aluminium', model: alu.range } }
        : { label: 'Best', name: spec.styles.aluminium ? `${spec.styles.aluminium.label || 'Aluminium'}` : 'Aluminium', answers: { style: 'aluminium', model: 'parts' } },
    ];
  }
  return picks.map(p => {
    const answers = { ...base, ...p.answers };
    const res = planFor(answers, ctx);
    return { ...p, answers, plan: res?.plan || null, total: res?.total || null, heightMm: res?.heightMm };
  });
}
