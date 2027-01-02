// Whole-home ducted and multi-split heat pumps (Kyle, 2/1/2027), beside the
// single-room highwall the heat pump calculator already quotes.
//
// Kyle gave no sizing rules or prices for these, so what is here are stated
// defaults, every one of them changeable in Presenter Setup › Heat Pump
// Install Calculator › Ducted and multi-split:
//
//   Sizing      room by room, each named and sized in m² (times the ceiling
//               height) or m³, at 0.05, 0.055 or 0.06 kW per m³ by
//               insulation, the same as a single room; the system covers the
//               rooms added together.
//   Ducted      the units that cover the load are offered, smallest first;
//               an outlet in each room, 6m of duct to each outlet, one return
//               air grille, and a wall controller or, zoned, the ZoneIQ kit
//               for up to 4 or up to 10 zones; 5m of ⅜ – ⅝ pipe by default.
//   Multi-split each room gets the smallest indoor unit that covers its own
//               load; the outdoor units that cover the whole load and take
//               that many indoor units are offered, smallest first. 5m of pipe to each
//               indoor unit, ¼ – ⅜ for units up to 4kW and ¼ – ½ above.
//   Labour      by the hour, at the rate set in Setup (nothing until it is set):
//               ducted 16 hours plus 1.5 an outlet; multi-split 4 hours for the
//               outdoor unit plus 5 an indoor unit.
//
// The units themselves come off the Price List. Listed in Setup, those are
// the ones used. Left empty, the calculator finds them: a product with
// "ducted" in its name, description or category is a ducted unit; one with
// "multi" and "outdoor" (or a number of ports or rooms) is a multi-split
// outdoor unit, one with "multi" and "indoor" or "wall" an indoor unit. The
// heating kW is read from the name ("8.0HEAT", "heating 8.0kW", else the
// largest "kW" figure), and a multi-split outdoor unit takes the number of
// ports its name gives, else 4.
import { heatLoadKw } from './heatpumpSizing';
import { readSpec } from './heatpumpInstall';

// Kyle, 2/1/2027: single room or several first. Several rooms asks whether
// the roof cavity is over 1.1m high in the centre: yes offers ducted or
// multi-split, no offers multi-split only.
export const SYSTEM_KINDS = [
  { value: 'highwall', label: 'Single room', sub: 'A highwall heat pump for one room' },
  { value: 'rooms', label: 'Multiple rooms', sub: 'Ducted or multi-split, room by room' },
];
export const CAVITY_MIN_M = 1.1;

export const SYSTEM_DEFAULTS = {
  perHour: 0, costPerHour: 0,
  ducted: {
    units: [],
    zone4ProductId: null, zone10ProductId: null,
    outletProductId: null, ductProductId: null, returnProductId: null, controllerProductId: null,
    ductPerOutletM: 6, pipeMetres: 5, hoursBase: 16, hoursPerOutlet: 1.5,
  },
  multi: {
    outdoors: [], heads: [],
    pipePerHeadM: 5, hoursOutdoor: 4, hoursPerHead: 5, defaultMaxHeads: 4, smallPipeUpToKw: 4,
  },
};

const pos = (v, d) => (Number(v) > 0 ? Number(v) : d);
const round2 = n => Math.round((Number(n) || 0) * 100) / 100;

export function readSystems(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const D = SYSTEM_DEFAULTS;
  const unit = u => ({ productId: u?.productId || null, heatKw: pos(u?.heatKw, null) });
  return {
    perHour: pos(s.perHour, 0), costPerHour: pos(s.costPerHour, 0),
    ducted: {
      ...D.ducted, ...(s.ducted || {}),
      units: (Array.isArray(s.ducted?.units) ? s.ducted.units : []).map(unit).filter(u => u.productId),
      ductPerOutletM: pos(s.ducted?.ductPerOutletM, D.ducted.ductPerOutletM),
      pipeMetres: pos(s.ducted?.pipeMetres, D.ducted.pipeMetres),
      hoursBase: pos(s.ducted?.hoursBase, D.ducted.hoursBase),
      hoursPerOutlet: pos(s.ducted?.hoursPerOutlet, D.ducted.hoursPerOutlet),
    },
    multi: {
      ...D.multi, ...(s.multi || {}),
      outdoors: (Array.isArray(s.multi?.outdoors) ? s.multi.outdoors : [])
        .map(u => ({ ...unit(u), maxHeads: pos(u?.maxHeads, null) })).filter(u => u.productId),
      heads: (Array.isArray(s.multi?.heads) ? s.multi.heads : []).map(unit).filter(u => u.productId),
      pipePerHeadM: pos(s.multi?.pipePerHeadM, D.multi.pipePerHeadM),
      hoursOutdoor: pos(s.multi?.hoursOutdoor, D.multi.hoursOutdoor),
      hoursPerHead: pos(s.multi?.hoursPerHead, D.multi.hoursPerHead),
      defaultMaxHeads: pos(s.multi?.defaultMaxHeads, D.multi.defaultMaxHeads),
      smallPipeUpToKw: pos(s.multi?.smallPipeUpToKw, D.multi.smallPipeUpToKw),
    },
  };
}

const textOf = p => `${p?.name || ''} ${p?.description || ''} ${p?.category || ''}`;

/** A unit's heating kW, read off its name and description. */
export function heatKwOf(product) {
  const t = `${product?.name || ''} ${product?.description || ''}`;
  // "Heating 5.8kW" first, then "5.5HEAT": in "cooling 5.2kW heating 5.8kW"
  // the number before "heating" is the cooling one.
  const heat = t.match(/heat(?:ing)?\s*(?:capacity)?\s*:?\s*(\d+(?:\.\d+)?)/i) || t.match(/(\d+(?:\.\d+)?)\s*(?:kw)?\s*heat/i);
  if (heat) return Number(heat[1]);
  const kws = [...t.matchAll(/(\d+(?:\.\d+)?)\s*kw/gi)].map(m => Number(m[1])).filter(n => n > 0);
  return kws.length ? Math.max(...kws) : null;
}
export function portsOf(product) {
  const m = textOf(product).match(/(\d)\s*[- ]?(?:port|room|way|head|zone)s?\b/i);
  return m ? Number(m[1]) : null;
}

// Not the units: the bits that go with them.
const ACCESSORY = /grille|diffuser|outlet|flex|plenum|controller|collar|spigot|register|damper|\bduct\b|\bducting\b|bracket|cover|filter|remote/i;

/** The units this system has to choose from: Setup's list, else found on the Price List. */
export function unitsFor(kind, stored, products) {
  const s = readSystems(stored);
  const find = id => products.find(p => p.id === id) || null;
  const withProduct = list => list.map(u => ({ ...u, product: find(u.productId) }))
    .map(u => ({ ...u, heatKw: u.heatKw || heatKwOf(u.product) }))
    .filter(u => u.product && u.heatKw > 0);
  const active = products.filter(p => p.is_active !== false && !ACCESSORY.test(p.name || ''));
  const found = test => active.filter(p => test(textOf(p))).map(p => ({ productId: p.id, product: p, heatKw: heatKwOf(p) }))
    .filter(u => u.heatKw > 0);
  const byKw = list => list.sort((a, b) => a.heatKw - b.heatKw || (a.product.unit_price || 0) - (b.product.unit_price || 0));
  if (kind === 'ducted') {
    return byKw(s.ducted.units.length ? withProduct(s.ducted.units) : found(t => /ducted/i.test(t)));
  }
  if (kind === 'outdoor') {
    const list = s.multi.outdoors.length ? withProduct(s.multi.outdoors)
      : found(t => /multi/i.test(t) && (/outdoor|condenser|\bodu\b/i.test(t) || /\d\s*[- ]?(?:port|room|way|head|zone)/i.test(t)));
    return byKw(list.map(u => ({ ...u, maxHeads: u.maxHeads || portsOf(u.product) || s.multi.defaultMaxHeads })));
  }
  if (kind === 'head') {
    return byKw(s.multi.heads.length ? withProduct(s.multi.heads)
      : found(t => /multi/i.test(t) && /indoor|head|high ?wall|wall mount/i.test(t) && !/outdoor|condenser/i.test(t)));
  }
  return [];
}

// The pair coil of a size, as part of its roll: the same rule as a highwall.
function pipeLine({ key, sizeKey, metres, spec, find, label }) {
  const size = spec.pipeSizes.find(p => p.key === sizeKey && p.productId);
  if (size) {
    const roll = size.rollMetres;
    return { key, label: roll > 0 ? `${label}, pair coil ${size.label} — ${metres}m off a ${roll}m roll` : `${label}, pair coil ${size.label}`,
      qty: roll > 0 ? round2(metres / roll) : metres, product: find(size.productId) };
  }
  const generic = spec.components.find(c => c.key === 'paircoil');
  return { key, label: `${label}, pair coil (${metres}m)`, qty: metres, product: find(generic?.productId) };
}

function finish({ lines, labour, s }) {
  const priced = lines.filter(l => l.qty > 0).map(l => ({ ...l, total: Math.round((l.product?.unit_price || 0) * l.qty) }));
  const lab = labour.filter(l => l.quantity > 0 && l.charge > 0);
  const materials = priced.reduce((t, l) => t + l.total, 0);
  const labourTotal = lab.reduce((t, l) => t + Math.round(l.charge * l.quantity), 0);
  return {
    lines: priced, labour: lab, noLabour: !(s.perHour > 0),
    missing: priced.filter(l => !l.product).map(l => l.label),
    exGst: materials + labourTotal, incGst: Math.round((materials + labourTotal) * 1.15),
  };
}

const mountLines = (spec, mountKey, find, n = 1) => {
  const mount = spec.mounts.find(m => m.key === mountKey);
  return (mount?.parts || []).filter(p => p.productId && p.qty > 0)
    .map(p => ({ key: `mount_${p.key}`, label: p.label, qty: p.qty * n, product: find(p.productId) }));
};
const isolatorLine = (spec, find) => {
  const c = spec.components.find(x => x.key === 'isolator');
  return { key: 'isolator', label: 'Isolator switch', qty: c?.qty || 1, product: find(c?.productId) };
};

// Each room's load (Kyle, 2/1/2027): named, sized in square metres (times the
// ceiling height) or straight in cubic metres.
export function roomLoads(rooms = [], ceilingM, insulation) {
  return rooms.map((r, i) => {
    const m3 = r.unit === 'm3' ? Number(r.size) || 0 : (Number(r.size ?? r.m2) || 0) * (Number(ceilingM) || 0);
    const loadKw = round2(heatLoadKw({ m2: m3, ceilingHeightM: 1, insulation }));
    return { n: i + 1, name: String(r.name || '').trim() || `Room ${i + 1}`, unit: r.unit === 'm3' ? 'm3' : 'm2', size: Number(r.size ?? r.m2) || 0, m3: round2(m3), loadKw };
  });
}
const sizeWords = r => (r.unit === 'm3' ? `${r.size}m³` : `${r.size}m²`);

/** The brand, as the first word of a unit's name ("Rinnai Ducted 16.0HEAT" is Rinnai). */
export const brandOf = u => String(u?.product?.name || '').trim().split(/\s+/)[0] || 'Other';

// The ZoneIQ kit for a number of zones (Kyle, 2/1/2027): the up-to-4 kit, else
// the up-to-10. Setup's picks, else found on the Price List by "zone" and
// "4" or "10" in the name.
export const ZONE_KITS = [{ key: 'zone4', maxZones: 4 }, { key: 'zone10', maxZones: 10 }];
export function zoneKitFor(zones, stored, products) {
  const n = Math.round(Number(zones) || 0);
  if (!(n > 0) || n > 10) return null;
  const s = readSystems(stored);
  const kit = ZONE_KITS.find(k => n <= k.maxZones);
  const picked = s.ducted[`${kit.key}ProductId`] ? products.find(p => p.id === s.ducted[`${kit.key}ProductId`]) : null;
  const found = products.find(p => p.is_active !== false && /zone\s*-?\s*iq|zoning/i.test(textOf(p))
    && new RegExp(`(^|\\D)${kit.maxZones}(\\s*-?\\s*zone|\\s*room|\\D|$)`, 'i').test(p.name || '')
    && !(kit.maxZones === 4 && /(^|\D)10(\D|$)/.test(p.name || '')));
  return { ...kit, zones: n, product: picked || found || null };
}

/** The units of a kind that cover a load, smallest first, grouped by brand for the picker. */
export function unitsCovering(list, loadKw, rooms = 0) {
  return list.filter(u => u.heatKw >= loadKw && (!rooms || !u.maxHeads || u.maxHeads >= rooms));
}

/** A whole-home ducted system, sized and priced. rooms: [{ name, size, unit }]. */
export function priceDucted({ rooms = [], ceilingM, insulation, unitId = null, zoning = false, zones = 0, pipeMetres, mount, installSpec, products }) {
  const spec = readSpec(installSpec);
  const s = readSystems(installSpec?.systems);
  const find = id => (id ? products.find(p => p.id === id) : null);
  const each = roomLoads(rooms, ceilingM, insulation);
  const loadKw = round2(each.reduce((t, r) => t + r.loadKw, 0));
  const units = unitsFor('ducted', installSpec?.systems, products);
  const fits = unitsCovering(units, loadKw);
  const unit = (unitId && fits.find(u => u.productId === unitId)) || fits[0] || null;
  const n = Math.max(1, each.length);
  const pipeM = pos(pipeMetres, s.ducted.pipeMetres);
  const kit = zoning ? zoneKitFor(zones, installSpec?.systems, products) : null;
  if (!unit) return { loadKw, rooms: each, unit: null, units, fits, overCapacity: units.length > 0 };
  const d = s.ducted;
  const lines = [
    { key: 'unit', label: 'Ducted heat pump', qty: 1, product: unit.product },
    { key: 'outlet', label: 'Ceiling outlet (diffuser), one a room', qty: n, product: find(d.outletProductId) },
    { key: 'duct', label: `Insulated flexible duct (${d.ductPerOutletM}m to each outlet)`, qty: round2(n * d.ductPerOutletM), product: find(d.ductProductId) },
    { key: 'return', label: 'Return air grille', qty: 1, product: find(d.returnProductId) },
    ...(kit ? [{ key: 'zoning', label: `Zoning kit, up to ${kit.maxZones} zones (${kit.zones} used)`, qty: 1, product: kit.product }]
      : [{ key: 'controller', label: 'Wall controller', qty: 1, product: find(d.controllerProductId) }]),
    pipeLine({ key: 'pipe', sizeKey: '9.52-15.9', metres: pipeM, spec, find, label: 'Refrigerant pipe' }),
    isolatorLine(spec, find),
    ...mountLines(spec, mount, find),
  ];
  const rate = Math.round(s.perHour * 100); const cost = Math.round(s.costPerHour * 100);
  const hours = round2(d.hoursBase + d.hoursPerOutlet * n);
  const labour = [{ label: `Install the ducted system (${d.hoursBase}h plus ${d.hoursPerOutlet}h an outlet)`, quantity: hours, charge: rate, cost }];
  return {
    ...finish({ lines, labour, s }), loadKw, rooms: each, unit, units, fits, outlets: n, pipeMetres: pipeM, hours, kit,
    name: `Ducted heat pump: ${unit.product.name}`,
    wording: {
      main: `Supply and install a whole-home ducted heat pump system: ${unit.product.quote_description || unit.product.name}, ${unit.heatKw}kW heating, with an outlet in each of ${n} room${n === 1 ? '' : 's'}${kit ? ` and ${kit.zones} zones` : ''}.`,
      inclusions: [
        ...each.map(r => `${r.name}: ${sizeWords(r)}, ${r.loadKw}kW`),
        `Ceiling outlets with insulated flexible ducting and a return air grille`,
        kit ? `Zoning: ${kit.zones} zones, each room or group of rooms on its own` : 'A wall controller',
        `${pipeM}m of refrigerant pipe between the indoor and outdoor units`,
      ],
      exclusions: ['Any electrical upgrade the switchboard needs', 'Access in the roof cavity is taken to be clear'],
    },
  };
}

/** A multi-split system: an indoor unit in each room off one outdoor unit. */
export function priceMulti({ rooms = [], ceilingM, insulation, outdoorId = null, pipePerHeadM, mount, installSpec, products }) {
  const spec = readSpec(installSpec);
  const s = readSystems(installSpec?.systems);
  const find = id => (id ? products.find(p => p.id === id) : null);
  const heads = unitsFor('head', installSpec?.systems, products);
  const outdoors = unitsFor('outdoor', installSpec?.systems, products);
  const each = roomLoads(rooms, ceilingM, insulation).map(r => ({ ...r, head: heads.find(h => h.heatKw >= r.loadKw) || null }));
  const loadKw = round2(each.reduce((t, r) => t + r.loadKw, 0));
  const fits = unitsCovering(outdoors, loadKw, each.length);
  const outdoor = (outdoorId && fits.find(o => o.productId === outdoorId)) || fits[0] || null;
  const short = each.filter(r => !r.head);
  if (!each.length || short.length || !outdoor) {
    return { loadKw, rooms: each, outdoor, heads, outdoors, fits, short, overCapacity: !!each.length && (short.length > 0 || !outdoor) };
  }
  const m = s.multi;
  const pipeM = pos(pipePerHeadM, m.pipePerHeadM);
  const lines = [
    { key: 'outdoor', label: 'Multi-split outdoor unit', qty: 1, product: outdoor.product },
    ...each.map(r => ({ key: `head-${r.n}`, label: `Indoor unit, ${r.name}`, qty: 1, product: r.head.product })),
    ...each.map(r => pipeLine({ key: `pipe-${r.n}`, sizeKey: r.head.heatKw > m.smallPipeUpToKw ? '6.35-12.7' : '6.35-9.5', metres: pipeM, spec, find, label: r.name })),
    isolatorLine(spec, find),
    ...mountLines(spec, mount, find),
  ];
  const rate = Math.round(s.perHour * 100); const cost = Math.round(s.costPerHour * 100);
  const hours = round2(m.hoursOutdoor + m.hoursPerHead * each.length);
  const labour = [{ label: `Install the multi-split (${m.hoursOutdoor}h for the outdoor unit plus ${m.hoursPerHead}h an indoor unit)`, quantity: hours, charge: rate, cost }];
  return {
    ...finish({ lines, labour, s }), loadKw, rooms: each, outdoor, heads, outdoors, fits, hours, pipePerHeadM: pipeM,
    name: `Multi-split heat pump: ${each.length} rooms`,
    wording: {
      main: `Supply and install a multi-split heat pump system: ${outdoor.product.quote_description || outdoor.product.name} (${outdoor.heatKw}kW heating) with ${each.length} indoor unit${each.length === 1 ? '' : 's'}.`,
      inclusions: [
        ...each.map(r => `${r.name}: ${r.head.product.name} (${r.head.heatKw}kW) for ${sizeWords(r)}, ${r.loadKw}kW`),
        `${pipeM}m of refrigerant pipe to each indoor unit`,
      ],
      exclusions: ['Any electrical upgrade the switchboard needs'],
    },
  };
}
