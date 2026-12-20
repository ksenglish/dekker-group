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
    // Trunking comes in lengths and is bought whole. A back-to-back takes one.
    trunkingLengthM: 2,
    // Cable follows the pipe, so a longer run is more of both. Kept separate
    // from the pipe in case the two ever stop matching.
    minCableMetres: 3,
  },

  // What goes on every install.
  //
  //   per: 'install'    one per job, however long the run
  //   per: 'pipeMetre'  one per metre of refrigerant pipe
  //   per: 'cableMetre' one per metre of cable run
  //   per: 'trunking'   one per length of trunking
  //
  // The order is the order they appear on the take-off, which is roughly the
  // order they come off the van.
  components: [
    { key: 'paircoil', label: 'Pair coil refrigerant piping', per: 'pipeMetre', productId: null },
    { key: 'isolator', label: 'Isolator switch', per: 'install', qty: 1, productId: null },
    { key: 'trunking', label: 'Trunking', per: 'trunking', productId: null },
    { key: 'trunkingCap', label: 'Trunking top cap', per: 'install', qty: 1, productId: null },
    // Feet are in the standard kit because that is how the kit was given to
    // us. A unit on a wall or roof bracket bolts to the bracket and arguably
    // does not need them; if that is right, set the quantity to 0 here and
    // add the feet to the ground and polyslab mounts instead. Left as it was
    // asked for rather than quietly decided.
    { key: 'feet', label: 'Outdoor unit feet', per: 'install', qty: 1, productId: null },
    { key: 'tps15', label: '1.5mm 3C+E TPS BU sheath', per: 'cableMetre', productId: null },
    { key: 'tps25', label: '2.5mm 2C+E TPS', per: 'cableMetre', productId: null },
  ],

  // What the outdoor unit stands on or hangs off. One of these is always
  // chosen, and it is the only question that changes what gets carried beyond
  // the standard kit.
  //
  // Concrete or pavers is the one that usually adds nothing — the slab is
  // already there — so it is left with no product rather than a made-up one.
  mounts: [
    { key: 'ground', label: 'Concrete or pavers',
      sub: 'Already there. The unit sits on its feet.', productId: null, qty: 1 },
    { key: 'polyslab', label: 'Polyslab',
      sub: 'A moulded base, laid on the ground.', productId: null, qty: 1 },
    { key: 'wall', label: 'Wall bracket',
      sub: 'Bolted to the wall, clear of the ground.', productId: null, qty: 1 },
    { key: 'roof', label: 'Roof bracket',
      sub: 'On a flat or low-pitch roof.', productId: null, qty: 1 },
  ],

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

/** The spec as stored, with anything missing filled from the defaults. */
export function readSpec(stored) {
  const s = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};

  // Components and mounts are matched up by key rather than by position, so a
  // spec saved before a part was added still reads, and a part dropped from
  // the defaults stops being asked about.
  const storedBy = (list, key) => {
    const m = new Map();
    for (const x of Array.isArray(list) ? list : []) if (x && x[key]) m.set(x[key], x);
    return m;
  };
  const byComponent = storedBy(s.components, 'key');
  const byMount = storedBy(s.mounts, 'key');

  return {
    rules: {
      minPipeMetres: num(s.rules?.minPipeMetres, DEFAULT_SPEC.rules.minPipeMetres),
      trunkingLengthM: num(s.rules?.trunkingLengthM, DEFAULT_SPEC.rules.trunkingLengthM),
      minCableMetres: num(s.rules?.minCableMetres, DEFAULT_SPEC.rules.minCableMetres),
    },
    components: DEFAULT_SPEC.components.map(d => ({
      ...d,
      productId: byComponent.get(d.key)?.productId ?? null,
      qty: num(byComponent.get(d.key)?.qty, d.qty ?? 1),
    })),
    mounts: DEFAULT_SPEC.mounts.map(d => ({
      ...d,
      productId: byMount.get(d.key)?.productId ?? null,
      qty: num(byMount.get(d.key)?.qty, d.qty ?? 1),
    })),
    labour: { ...DEFAULT_SPEC.labour, ...(s.labour || {}) },
  };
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
 */
export function takeOff({ pipeMetres, mount, spec, unitKw = 0 }) {
  const s = readSpec(spec);
  const { minPipeMetres, trunkingLengthM, minCableMetres } = s.rules;

  const asked = Number(pipeMetres) || 0;
  const pipe = Math.max(minPipeMetres, asked);
  const cable = Math.max(minCableMetres, asked);
  const backToBack = pipe <= minPipeMetres;

  // Trunking is bought in lengths and cut, so a run needs as many whole
  // lengths as it takes to reach. The standard install takes one.
  const trunking = trunkingLengthM > 0 ? Math.ceil(pipe / trunkingLengthM) : 0;

  const chosen = s.mounts.find(m => m.key === mount) || null;

  return {
    backToBack,
    pipeMetres: Math.round(pipe * 100) / 100,
    cableMetres: Math.round(cable * 100) / 100,
    extraMetres: Math.round(Math.max(0, pipe - minPipeMetres) * 100) / 100,
    minPipeMetres,
    trunkingLengths: trunking,
    trunkingLengthM,
    mount: chosen ? chosen.key : null,
    mountLabel: chosen ? chosen.label : null,
    unitKw,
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
    const qty = quantityFor(c, plan);
    if (qty > 0) lines.push({ key: c.key, label: c.label, qty, product: find(c.productId) });
  }

  // The mount, where the chosen one has a product. Concrete usually does not:
  // the slab is already there and there is nothing to buy.
  const mount = s.mounts.find(m => m.key === plan.mount);
  if (mount && mount.productId) {
    lines.push({ key: `mount_${mount.key}`, label: mount.label, qty: mount.qty, product: find(mount.productId) });
  }

  const priced = lines.map(l => ({
    ...l,
    unitPrice: l.product?.unit_price || 0,
    total: (l.product?.unit_price || 0) * l.qty,
  }));

  const materials = priced.reduce((t, l) => t + l.total, 0);
  const labour = Math.round((s.labour.perInstall || 0) * 100)
    + Math.round((s.labour.perExtraMetre || 0) * 100) * plan.extraMetres;

  return {
    lines: priced,
    // Which parts have nothing picked for them yet, so a total that is light
    // says why rather than just being wrong. A mount with no product is not
    // missing — concrete is meant to have none.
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
