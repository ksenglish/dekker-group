// Putting a single-room highwall heat pump in.
//
// The sizing — what kW the room needs and which unit covers it — is
// heatpumpSizing.js and is not repeated here. This is the rest of the job:
// what gets carried to site and fitted once the unit is chosen.
//
// The standard install is back to back. The indoor unit goes on the wall, the
// outdoor unit goes on the other side of that same wall, and the pipe run is
// the thickness of the wall plus enough to turn into each unit. Three metres
// covers it, so three metres is the minimum we price.
//
// Two of the parts are not the same on every install. A 2.5kW unit takes
// ¼ – ⅜ pair coil and a 9kW takes ⅜ – ⅝; the bigger unit draws more and wants
// a bigger isolator. Which size a model takes is printed in its own technical
// table and lives on the model in shared/heatpumpModels.json. Which product
// that size is on the Price List is set in Presenter Setup. A model with
// nothing recorded falls back to the standard coil and isolator, so a table
// that has not been filled in yet still quotes.
//
// None of the quantities below are law. They are the defaults; the real ones
// live in Presenter Setup, because what goes on an install and which Price
// List item each part is are decisions the business makes and changes. What is
// in here is the arithmetic those decisions feed.

// How a back-to-back install is made up, until somebody says otherwise.
export const DEFAULT_SPEC = {
  rules: {
    // The shortest run there is: straight through the wall. Priced as the
    // minimum however short the actual run, because the coil is bought in a
    // length and the offcut is not worth chasing.
    minPipeMetres: 3,
    // Trunking comes in lengths and is bought whole.
    trunkingLengthM: 2,
    // Trunking does not cover the whole run: the last stretch is behind the
    // wall or into the unit. A 3m back-to-back is 2m of trunking.
    trunkingLessThanPipeM: 1,
    // Cable follows the pipe, so a longer run is more of both. Kept separate
    // from the pipe in case the two ever stop matching.
    minCableMetres: 3,
  },

  // What goes on every install, whatever unit it is.
  //
  //   per: 'install'    one per job, however long the run
  //   per: 'pipeMetre'  one per metre of refrigerant pipe
  //   per: 'cableMetre' one per metre of cable run
  //   per: 'trunking'   one per length of trunking
  //
  // The pair coil and the isolator here are the fallback: wherever the chosen
  // model's technical figures are recorded, the size-specific ones under
  // pipeSizes and isolators are quoted instead.
  //
  // The order is the order they appear on the take-off, which is roughly the
  // order they come off the van.
  components: [
    { key: 'paircoil', label: 'Pair coil refrigerant piping', per: 'pipeMetre', productId: null },
    { key: 'isolator', label: 'Isolator switch', per: 'install', qty: 1, productId: null },
    { key: 'trunking', label: 'Trunking', per: 'trunking', productId: null },
    { key: 'trunkingCap', label: 'Trunking top cap', per: 'install', qty: 1, productId: null },
    { key: 'tps15', label: '1.5mm 3C+E TPS BU sheath', per: 'cableMetre', productId: null },
    { key: 'tps25', label: '2.5mm 2C+E TPS', per: 'cableMetre', productId: null },
  ],

  // Pair coil by the size the unit takes, in millimetres, liquid then gas.
  // The sizes are the ones the trade sells; a unit whose figures match none of
  // them falls back to the generic coil rather than being priced on the wrong
  // one.
  // rollMetres is how much pipe the Price List product is: these are sold as
  // a roll, so the product's price is the roll's price and an install that
  // uses 3 metres of a 20 metre roll carries 3/20 of it, not three of them.
  // The rest stays on the van for the next job. Set to nothing where the
  // product really is priced by the metre.
  pipeSizes: [
    { key: '6.35-9.5', label: '¼ – ⅜', liquidMm: 6.35, gasMm: 9.5, rollMetres: 20, productId: null },
    { key: '6.35-12.7', label: '¼ – ½', liquidMm: 6.35, gasMm: 12.7, rollMetres: 20, productId: null },
    { key: '6.35-15.9', label: '¼ – ⅝', liquidMm: 6.35, gasMm: 15.9, rollMetres: 20, productId: null },
    { key: '9.52-15.9', label: '⅜ – ⅝', liquidMm: 9.52, gasMm: 15.9, rollMetres: 20, productId: null },
  ],

  // The logo shown when the customer is choosing a brand, as a file in the
  // Marketing Library. Nothing picked leaves the brand's name set large,
  // which is a card that still works rather than an empty box.
  brandLogos: {},

  // The isolator the unit's draw calls for. The smallest one that covers it is
  // the one quoted — an install does not get a 32A switch because the list
  // happens to run that far.
  isolators: [
    { key: 'iso20', label: 'Up to 20A', maxAmps: 20, productId: null },
    { key: 'iso25', label: 'Up to 25A', maxAmps: 25, productId: null },
    { key: 'iso32', label: 'Up to 32A', maxAmps: 32, productId: null },
  ],

  // What the outdoor unit stands on or hangs off. One of these is always
  // chosen, and each carries whatever it takes — a polyslab is the slab and
  // the feet that sit on it, not just the slab.
  //
  // The feet live here rather than in the kit above because a unit on a wall
  // or roof bracket bolts to the bracket and never stands on feet. In the kit,
  // every bracket install was quoting a set nobody fits.
  mounts: [
    { key: 'ground', label: 'Concrete or pavers',
      sub: 'Already there. The unit sits on its feet.',
      parts: [{ key: 'feet', label: 'Outdoor unit feet', productId: null, qty: 1 }] },
    { key: 'polyslab', label: 'Polyslab',
      sub: 'A moulded base, laid on the ground.',
      parts: [
        { key: 'slab', label: 'Polyslab', productId: null, qty: 1 },
        { key: 'feet', label: 'Outdoor unit feet', productId: null, qty: 1 },
      ] },
    { key: 'wall', label: 'Wall bracket',
      sub: 'Bolted to the wall, clear of the ground.',
      parts: [{ key: 'bracket', label: 'Wall bracket', productId: null, qty: 1 }] },
    { key: 'roof', label: 'Roof bracket',
      sub: 'On a flat or low-pitch roof.',
      parts: [{ key: 'bracket', label: 'Roof bracket', productId: null, qty: 1 }] },
  ],

  // Asked about on the calculator and added when the answer says so.
  extras: {
    // Where the condensate cannot fall away on its own.
    condensatePump: { label: 'Condensate pump', productId: null, qty: 1 },
    // Trunking does not go round a corner on its own.
    cornerBend: { label: 'Trunking corner bend', productId: null },
  },

  // Put in at whatever the business charges. Left at nothing rather than a
  // made-up rate, because a made-up rate is a quote nobody checked.
  //
  // What it costs us is kept apart from what we charge: margin is the
  // difference between them and one number cannot be both. Left at nothing,
  // the cost is taken to be the charge — a proposal showing no margin on
  // labour is wrong in the safe direction, where one showing all of it is how
  // a job gets quoted at a loss.
  labour: { perInstall: 0, costPerInstall: 0, perExtraMetre: 0, costPerExtraMetre: 0 },
};

const num = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
const atLeastZero = (v, fallback) =>
  (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);

/** Quantities go to the job as NUMERIC(10,2), so the screen rounds the same
 *  way the database will and the two cannot disagree by a cent. */
const round2 = n => Math.round((Number(n) || 0) * 100) / 100;

// Matched up by key rather than by position, so a spec saved before a part was
// added still reads, and a part dropped from the defaults stops being asked
// about.
function keyed(list) {
  const m = new Map();
  for (const x of Array.isArray(list) ? list : []) if (x && x.key) m.set(x.key, x);
  return m;
}

/** The spec as stored, with anything missing filled from the defaults. */
export function readSpec(stored) {
  const s = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const byComponent = keyed(s.components);
  const byPipe = keyed(s.pipeSizes);
  const byIsolator = keyed(s.isolators);
  const byMount = keyed(s.mounts);

  return {
    rules: {
      minPipeMetres: num(s.rules?.minPipeMetres, DEFAULT_SPEC.rules.minPipeMetres),
      trunkingLengthM: num(s.rules?.trunkingLengthM, DEFAULT_SPEC.rules.trunkingLengthM),
      // Zero is a real answer here — trunking the whole length of the run —
      // so this one is read as "a number at all", not "a number above zero".
      trunkingLessThanPipeM: atLeastZero(
        s.rules?.trunkingLessThanPipeM, DEFAULT_SPEC.rules.trunkingLessThanPipeM),
      minCableMetres: num(s.rules?.minCableMetres, DEFAULT_SPEC.rules.minCableMetres),
    },
    components: DEFAULT_SPEC.components.map(d => ({
      ...d,
      productId: byComponent.get(d.key)?.productId ?? null,
      qty: num(byComponent.get(d.key)?.qty, d.qty ?? 1),
    })),
    pipeSizes: DEFAULT_SPEC.pipeSizes.map(d => ({
      ...d,
      productId: byPipe.get(d.key)?.productId ?? null,
      // Zero means the product is priced by the metre after all, so this is
      // read as "a number at all" rather than "a number above zero".
      rollMetres: atLeastZero(byPipe.get(d.key)?.rollMetres, d.rollMetres),
    })),
    brandLogos: (s.brandLogos && typeof s.brandLogos === 'object'
      && !Array.isArray(s.brandLogos)) ? { ...s.brandLogos } : {},
    isolators: DEFAULT_SPEC.isolators.map(d => ({
      ...d,
      productId: byIsolator.get(d.key)?.productId ?? null,
    })),
    mounts: DEFAULT_SPEC.mounts.map(d => {
      const saved = byMount.get(d.key);
      // A spec saved when a mount was a single product carries a bare
      // productId. Read it onto the mount's first part rather than dropping
      // it, so an upgrade does not quietly empty somebody's setup.
      const savedParts = Array.isArray(saved?.parts)
        ? keyed(saved.parts)
        : keyed(saved?.productId
          ? [{ key: d.parts[0].key, productId: saved.productId, qty: saved.qty }]
          : []);
      return {
        ...d,
        parts: d.parts.map(dp => ({
          ...dp,
          productId: savedParts.get(dp.key)?.productId ?? null,
          qty: num(savedParts.get(dp.key)?.qty, dp.qty ?? 1),
        })),
      };
    }),
    extras: {
      condensatePump: {
        ...DEFAULT_SPEC.extras.condensatePump,
        productId: s.extras?.condensatePump?.productId ?? null,
        qty: num(s.extras?.condensatePump?.qty, 1),
      },
      cornerBend: {
        ...DEFAULT_SPEC.extras.cornerBend,
        productId: s.extras?.cornerBend?.productId ?? null,
      },
    },
    labour: { ...DEFAULT_SPEC.labour, ...(s.labour || {}) },
    // Whole-home ducted and multi-split (Kyle, 2/1/2027): read and filled in
    // by heatpumpSystems.js, kept here as stored so a save keeps it.
    systems: s.systems && typeof s.systems === 'object' && !Array.isArray(s.systems) ? s.systems : {},
  };
}

/**
 * Which pair coil a model takes, by the pipe its own table says it needs.
 *
 * Null where the model has no figures recorded, or they match no size we
 * stock — the caller falls back to the generic coil, which is light on detail
 * but is never silently the wrong size.
 */
export function pipeSizeFor(model, spec) {
  if (!model || !(model.pipeGasMm > 0)) return null;
  const s = spec && spec.pipeSizes ? spec : readSpec(spec);
  return s.pipeSizes.find(p => p.gasMm === model.pipeGasMm
    && (!model.pipeLiquidMm || p.liquidMm === model.pipeLiquidMm)) || null;
}

/**
 * Which isolator a model takes: the smallest that covers what it draws.
 *
 * An install does not get a 32A switch because the list happens to run that
 * far. Null where the draw is not recorded, or is beyond every switch on the
 * list — the second is worth seeing rather than rounding down.
 */
export function isolatorFor(model, spec) {
  if (!model || !(model.maxAmps > 0)) return null;
  const s = spec && spec.isolators ? spec : readSpec(spec);
  return [...s.isolators]
    .sort((a, b) => a.maxAmps - b.maxAmps)
    .find(i => i.maxAmps >= model.maxAmps) || null;
}

/**
 * The take-off.
 *
 * `pipeMetres` is the run as measured, or nothing for a straight back-to-back.
 * Either way it is never priced below the minimum: a two-metre run still costs
 * a three-metre length of coil.
 *
 * `mount` is one of the mount keys. An unknown one is treated as no mount
 * rather than guessed at — a quote missing a bracket is a question somebody
 * asks, where a quote with the wrong bracket on it is one nobody does.
 *
 * `model` is the row out of the sizing table, which carries the pipe size and
 * the draw this unit needs.
 */
export function takeOff({
  pipeMetres, mount, spec, model = null, condensatePump = false, corners = 0,
}) {
  const s = readSpec(spec);
  const { minPipeMetres, trunkingLengthM, trunkingLessThanPipeM, minCableMetres } = s.rules;

  const asked = Number(pipeMetres) || 0;
  const pipe = Math.max(minPipeMetres, asked);
  const cable = Math.max(minCableMetres, asked);
  const backToBack = pipe <= minPipeMetres;

  // Trunking does not cover the whole run — the last stretch goes through
  // the wall and into the unit — so it is the pipe less that much. It is then
  // bought in whole lengths, because it is cut from them: a 3m back-to-back
  // is 2m of trunking, which is one 2m length.
  const trunkMetres = Math.max(0, pipe - trunkingLessThanPipeM);
  const trunking = trunkingLengthM > 0 ? Math.ceil(trunkMetres / trunkingLengthM) : 0;

  const chosen = s.mounts.find(m => m.key === mount) || null;
  const pipeSize = pipeSizeFor(model, s);
  const isolator = isolatorFor(model, s);

  return {
    backToBack,
    pipeMetres: Math.round(pipe * 100) / 100,
    cableMetres: Math.round(cable * 100) / 100,
    extraMetres: Math.round(Math.max(0, pipe - minPipeMetres) * 100) / 100,
    minPipeMetres,
    trunkingLengths: trunking,
    trunkingLengthM,
    trunkingMetres: Math.round(trunkMetres * 100) / 100,
    trunkingLessThanPipeM,
    mount: chosen ? chosen.key : null,
    mountLabel: chosen ? chosen.label : null,

    model: model ? model.model : null,
    unitKw: model?.kwMax || 0,
    pipeSize,
    pipeSizeLabel: pipeSize ? pipeSize.label : null,
    // How much pipe the roll holds, so the read-back can say what fraction of
    // one this job takes.
    pipeRollMetres: pipeSize?.rollMetres > 0 ? pipeSize.rollMetres : 0,
    isolator,
    isolatorLabel: isolator ? isolator.label : null,
    // Beyond what the unit's own table allows. Worth saying out loud rather
    // than quoting a run the manufacturer will not stand behind.
    overPipeLimit: !!(model?.maxPipeM > 0 && pipe > model.maxPipeM),
    maxPipeM: model?.maxPipeM || 0,
    // The unit draws more than any switch on the list covers, which is a
    // setup to fix rather than a number to round down.
    isolatorUnknown: !!(model?.maxAmps > 0 && !isolator),
    maxAmps: model?.maxAmps || 0,

    condensatePump: !!condensatePump,
    corners: Math.max(0, Math.round(Number(corners) || 0)),
  };
}

/** How many of each part the take-off calls for. */
function quantityFor(component, plan) {
  switch (component.per) {
    case 'pipeMetre': return plan.pipeMetres;
    case 'cableMetre': return plan.cableMetres;
    case 'trunking': return plan.trunkingLengths;
    case 'install': default: return component.qty ?? 1;
  }
}

/**
 * What it comes to, against the products picked in Presenter Setup.
 *
 * `unit` is the heat pump itself — the Price List product for the model the
 * sizing landed on. It is passed in rather than looked up here because which
 * model suits the room is heatpumpSizing.js's business, not this file's.
 */
export function priceUp({ plan, spec, products, unit = null }) {
  if (!plan) return null;
  const s = readSpec(spec);
  const find = id => (id ? products.find(p => p.id === id) : null);

  const lines = [];

  // The unit first: it is what the customer thinks they are buying, and a
  // list that opens with trunking reads like a hardware docket.
  if (unit) {
    lines.push({ key: 'unit', label: 'Heat pump', qty: 1, product: unit });
  }

  for (const c of s.components) {
    // The coil and the isolator this unit actually takes stand in for the
    // generic ones wherever the model's table says which they are.
    if (c.key === 'paircoil' && plan.pipeSize) {
      // The product is a roll, and its price is the roll's. An install that
      // uses 3 metres of a 20 metre roll carries 3/20 of it — the remaining
      // 17 metres is still on the van and still ours to sell. Quoting three
      // whole rolls for a back-to-back was costing the customer $900 of pipe
      // on a job that uses $46 of it.
      const roll = plan.pipeSize.rollMetres;
      lines.push({
        key: 'paircoil',
        label: roll > 0
          ? `Pair coil ${plan.pipeSize.label} — ${plan.pipeMetres}m off a ${roll}m roll`
          : `Pair coil ${plan.pipeSize.label}`,
        // Rounded here, to the two places the job's own quantity column keeps,
        // so what the screen adds up and what lands on the job agree.
        qty: roll > 0 ? round2(plan.pipeMetres / roll) : plan.pipeMetres,
        product: find(plan.pipeSize.productId),
      });
      continue;
    }
    if (c.key === 'isolator' && plan.isolator) {
      lines.push({
        key: 'isolator',
        label: `Isolator switch, ${plan.isolator.label.toLowerCase()}`,
        qty: c.qty ?? 1,
        product: find(plan.isolator.productId),
      });
      continue;
    }
    const qty = quantityFor(c, plan);
    if (qty > 0) lines.push({ key: c.key, label: c.label, qty, product: find(c.productId) });
  }

  // The mount, and everything it takes. Concrete usually has only the feet:
  // the slab is already there and there is nothing else to buy.
  const mount = s.mounts.find(m => m.key === plan.mount);
  for (const part of mount?.parts || []) {
    if (!part.productId || !(part.qty > 0)) continue;
    lines.push({
      key: `mount_${mount.key}_${part.key}`,
      label: part.label,
      qty: part.qty,
      product: find(part.productId),
    });
  }

  // What was asked about on the way through.
  const { condensatePump, cornerBend } = s.extras;
  if (plan.condensatePump && condensatePump.productId) {
    lines.push({
      key: 'condensatePump', label: condensatePump.label,
      qty: condensatePump.qty || 1, product: find(condensatePump.productId),
    });
  }
  if (plan.corners > 0 && cornerBend.productId) {
    lines.push({
      key: 'cornerBend', label: cornerBend.label,
      qty: plan.corners, product: find(cornerBend.productId),
    });
  }

  const priced = lines.map(l => ({
    ...l,
    unitPrice: l.product?.unit_price || 0,
    // Rounded at the line, where an invoice rounds. A part of a roll is a
    // fraction of a quantity, and carrying a third of a cent through to the
    // total is how a quote and the job it becomes end up a cent apart.
    total: Math.round((l.product?.unit_price || 0) * l.qty),
  }));

  const materials = priced.reduce((t, l) => t + l.total, 0);
  const labour = Math.round((s.labour.perInstall || 0) * 100)
    + Math.round((s.labour.perExtraMetre || 0) * 100) * plan.extraMetres;

  return {
    lines: priced,
    // Which parts have nothing picked for them yet, so a total that is light
    // says why rather than just being wrong. A mount part or an extra with no
    // product is not missing — it was never going to be on this quote.
    missing: priced.filter(l => !l.product).map(l => l.label),
    materials,
    labour: Math.round(labour),
    exGst: Math.round(materials + labour),
    incGst: Math.round((materials + labour) * 1.15),
  };
}

/** The labour lines, for a proposal that wants them with their cost against them. */
export function labourLines({ plan, spec }) {
  if (!plan) return [];
  const s = readSpec(spec);
  const l = s.labour || {};
  return [
    { label: 'Install the heat pump', quantity: 1,
      charge: Math.round((l.perInstall || 0) * 100), cost: Math.round((l.costPerInstall || 0) * 100) },
    { label: 'Extra pipe run', quantity: plan.extraMetres,
      charge: Math.round((l.perExtraMetre || 0) * 100), cost: Math.round((l.costPerExtraMetre || 0) * 100) },
  ].filter(x => x.quantity > 0 && x.charge > 0);
}

/**
 * How the install reads on the quote: the unit's own description, then the
 * extras that came with this one as Inclusions — a polyslab, a wall bracket,
 * a condensate pump, a longer pipe run — rather than a bullet for the pair
 * coil, the isolator and every length of trunking (Kyle, 23/12/2026). Goes to
 * the proposal as its quote_wording.
 *
 * `lines` are priceUp's. The feet are part of any ground install and the
 * corner bends part of the trunking, so neither is called out.
 */
export function quoteWording({ plan, lines = [], unit = null, model = null }) {
  if (!plan) return null;
  const words = l => String(l.product?.quote_description || l.product?.name || l.label || '').trim();
  const main = String(unit?.quote_description || unit?.name || (model?.model ? `Heat pump ${model.model}` : '')).trim();
  const inclusions = [];
  for (const l of lines) {
    const isMountPart = l.key.startsWith('mount_') && !l.key.endsWith('_feet');
    if ((isMountPart || l.key === 'condensatePump') && l.product) inclusions.push(words(l));
  }
  if (!plan.backToBack && plan.pipeMetres > 0) {
    inclusions.push(`${plan.pipeMetres}m pipe run between the indoor and outdoor units`);
  }
  return { main, inclusions: inclusions.filter(Boolean), exclusions: [] };
}
