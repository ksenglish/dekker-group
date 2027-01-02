// The gate calculator (Kyle, 2/1/2027): a pedestrian or driveway gate on its
// own, for a job with no fence. It uses the fence calculator's gates as they
// are set up in Presenter Setup › Fence Calculator › Gates (range › brand ›
// model, each with its kit off the Price List and the hours to hang it) and
// the fence's own rates for any new gate posts: the post picked for that
// height, its concrete, and the per-post labour.
import { readSpec, priceGate, gateWording, gateName, labourRates } from './palingFence';

export const GATE_KINDS = [
  { value: 'pedestrian', label: 'Pedestrian gate', sub: 'A single gate to walk through' },
  { value: 'driveway', label: 'Driveway gate', sub: 'Double, wide or sliding gates for a vehicle' },
];

// A gate is a driveway gate when it is 2m wide or more, or its name says so.
// The gates set up in Presenter Setup are not marked either way, so this is
// worked out rather than asked for.
export const DRIVEWAY_FROM_MM = 2000;
export function gateKind(gate) {
  const words = `${gate?.range || ''} ${gate?.model || ''}`;
  if (/driveway|double|sliding|vehicle|swing pair/i.test(words)) return 'driveway';
  if (Number(gate?.widthMm) >= DRIVEWAY_FROM_MM) return 'driveway';
  return 'pedestrian';
}

/** The gates of a kind, set up with a model name. */
export function gatesOfKind(spec, kind) {
  return readSpec(spec).gates.filter(g => g.model && gateKind(g) === kind);
}

export const POST_OPTIONS = [
  { value: 2, label: 'Two new posts', sub: 'One each side of the gateway' },
  { value: 1, label: 'One new post', sub: 'The other side is an existing post or a wall' },
  { value: 0, label: 'No new posts', sub: 'It hangs on posts or walls already there' },
];

const cents = v => Math.round((Number(v) || 0) * 100);

/**
 * A gate on its own: its kit and hanging time, plus the new posts it needs
 * at the fence's post rates. heightMm picks the post; it is the gate's own
 * height where the gate has one.
 */
export function priceStandaloneGate({ gate, pick = {}, posts = 0, heightMm = null, spec, products }) {
  if (!gate) return null;
  const s = readSpec(spec);
  const find = id => (id ? products.find(p => p.id === id) : null);
  const kit = priceGate({ gate, spec, products });
  const high = gate.heightMm || Number(heightMm) || null;
  // The post for this height, else the next height up, else the tallest.
  const heights = s.heights.filter(h => h.postProductId);
  const height = heights.find(h => h.mm === high) || heights.find(h => h.mm > (high || 0)) || heights[heights.length - 1] || null;
  const lines = kit.lines.map(l => ({ key: l.key, label: l.label, qty: l.qty, product: l.product }));
  const labour = [...kit.labour];
  const n = Math.max(0, Math.min(2, Number(posts) || 0));
  if (n > 0) {
    lines.push({ key: 'gate-post', label: `Gate post${n === 1 ? '' : 's'}${height ? ` for a ${(height.mm / 1000).toFixed(1)}m gate` : ''}`, qty: n, product: find(height?.postProductId) });
    const bags = n * Math.max(0, Number(s.rules.bagsPerPost) || 0);
    if (bags > 0) lines.push({ key: 'concrete', label: 'Concrete', qty: bags, product: find(s.components.concrete.productId) });
    const r = labourRates(spec).post;
    if (cents(r.charge) > 0) labour.push({ label: 'Dig, brace and concrete the gate posts', quantity: n, charge: cents(r.charge), cost: cents(r.cost) });
  }
  for (const l of lines) l.total = (l.product?.unit_price || 0) * l.qty;
  const materials = lines.reduce((t, l) => t + l.total, 0);
  const lab = labour.reduce((t, l) => t + l.charge * l.quantity, 0);
  const widthMm = gate.widthMm || null;
  const wording = gateWording({ gate, pick, widthMm, heightMm: high, lines: kit.lines });
  // On its own there is no fence gateway; and "an" before a vowel, with the
  // brand keeping its capital.
  const called = [gate.brand && gate.brand !== 'Dekker built' ? gate.brand : '', gate.model.toLowerCase()].filter(Boolean).join(' ');
  const size = wording.main.match(/ \(([^)]*)\)/)?.[0] || '';
  wording.main = `Supply and hang ${/^[aeiou]/i.test(called) ? 'an' : 'a'} ${called}${size}.`;
  if (n > 0) wording.inclusions = [...wording.inclusions, `${n === 1 ? 'A new gate post' : 'Two new gate posts'} concreted in, minimum ${s.rules.embedmentMm || 600}mm deep`];
  if (n < 2) wording.exclusions = [...wording.exclusions, n === 1 ? 'The post or wall on the other side is taken to be sound enough to hang from or latch to' : 'The posts or walls it hangs on are taken to be sound enough to hang a gate from'];
  return {
    lines, labour, wording, heightMm: high, widthMm,
    name: gateName(gate, widthMm),
    missing: lines.filter(l => !l.product).map(l => l.label),
    noLabour: labour.length === 0,
    exGst: Math.round(materials + lab),
    incGst: Math.round((materials + lab) * 1.15),
  };
}
