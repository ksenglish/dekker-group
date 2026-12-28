import { useState, useEffect } from 'react';
import api from '../../lib/api';
import { readDeckSpec, DEFAULT_DECK_SPEC } from './deckBuild';
import ProductPick from '../../components/calc/ProductPick';
import styles from './PalingFenceSetup.module.css';
import own from './DeckSetup.module.css';

// How we build a deck, written down where it can be changed (Kyle,
// 29/12/2026). The Deck calculator reads every figure here: joist and bearer
// sizes and how far each spans, how far apart piles go and how deep, the
// decking types, labour, and which Price List product each part is.
//
// The figures it starts with are a guide based on NZS 3604, put in so the
// calculator works on day one. They're for Kyle to check and change.

const RULES = [
  ['joistSpacingMm', 'Joists at most', 'mm apart', 'A decking that needs closer joists uses its own spacing'],
  ['maxPileSpacingMm', 'Piles at most', 'mm apart along a bearer', 'Never further than the bearer can span either'],
  ['pileEmbedMm', 'Piles go', 'mm into the ground', 'Added to the height to choose the pile length'],
  ['concreteBagsPerPile', 'Concrete', 'bags per pile'],
  ['bracedOverMm', 'Brace piles taller than', 'mm above ground'],
  ['bracesPerBracedPile', 'Braces', 'per braced pile (0.5 = one between two)'],
  ['hangersPerJoist', 'Joist hangers', 'per joist'],
  ['fixingsPerCrossing', 'Joist to bearer', 'fixings where they cross'],
  ['fixingsPerPile', 'Bearer to pile', 'fixings per pile'],
  ['timberWastePct', 'Timber bought by the metre', '% over-order'],
  ['barrierOverMm', 'Warn a barrier is needed over', 'mm'],
  ['consentOverMm', 'Warn consent is likely over', 'mm'],
];

export default function DeckSetup() {
  const [spec, setSpec] = useState(() => readDeckSpec(null));
  const [products, setProducts] = useState([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      api.get('/settings/deck').then(r => r.data).catch(() => ({})),
      api.get('/products').then(r => r.data).catch(() => []),
    ]).then(([stored, list]) => { setSpec(readDeckSpec(stored)); setProducts(list); })
      .finally(() => setLoading(false));
  }, []);

  const set = patch => { setMsg(''); setSpec(s => ({ ...s, ...patch })); };
  const rule = (k, v) => set({ rules: { ...spec.rules, [k]: v } });
  const row = (list, i, patch) => set({ [list]: spec[list].map((m, n) => (n === i ? { ...m, ...patch } : m)) });
  const drop = (list, i) => set({ [list]: spec[list].filter((_, n) => n !== i) });

  async function save() {
    setSaving(true); setError(''); setMsg('');
    try {
      await api.put('/settings/deck', spec);
      setMsg('Saved. The Deck calculator uses this from the next deck on.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save that');
    } finally { setSaving(false); }
  }

  const num = (value, onChange, label, step = 1) => (
    <input type="number" min="0" step={step} aria-label={label} className={own.num} value={value}
      onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
  );
  const pick = (value, onChange) => (
    <ProductPick value={value} products={products} onChange={p => onChange(p?.id || p || null)} placeholder="Pick from the Price List" />
  );

  const members = (list, title, spanLabel) => (
    <>
      <h4 className={styles.sub}>{title}</h4>
      <div className={own.table}>
        <div className={own.headRow}><div>Size</div><div>Depth</div><div>Width</div><div>{spanLabel}</div><div>Length (0 = per m)</div><div>Product</div><div /></div>
        {spec[list].map((m, i) => (
          <div key={i} className={own.row}>
            <input aria-label={`${title} size`} value={m.size} onChange={e => row(list, i, { size: e.target.value })} />
            {num(m.depthMm, v => row(list, i, { depthMm: v }), 'Depth mm')}
            {num(m.widthMm, v => row(list, i, { widthMm: v }), 'Width mm')}
            {num(m.maxSpanMm, v => row(list, i, { maxSpanMm: v }), 'Span mm')}
            {num(m.stockLengthMm, v => row(list, i, { stockLengthMm: v }), 'Length mm')}
            {pick(m.productId, id => row(list, i, { productId: id }))}
            <button type="button" className={own.x} aria-label="Remove" onClick={() => drop(list, i)}>✕</button>
          </div>
        ))}
      </div>
      <button type="button" className={styles.reset}
        onClick={() => set({ [list]: [...spec[list], { size: '', depthMm: 140, widthMm: 45, maxSpanMm: 1500, stockLengthMm: 4800, productId: null }] })}>
        + A size
      </button>
    </>
  );

  return (
    <div className={styles.card}>
      <button type="button" className={styles.head} onClick={() => setOpen(o => !o)}>
        <span>
          <strong>Deck Calculator</strong>
          <em>Decking types, joists, bearers and piles: how we build a deck, and which Price List item each part is</em>
        </span>
        <span className={styles.chev}>{open ? '▾' : '▸'}</span>
      </button>

      {open && (loading ? <p className={styles.note}>Loading…</p> : (
        <div className={styles.body}>
          <p className={styles.note}>
            The figures it starts with are a guide based on NZS 3604 (SG8 H3.2 framing, H5 piles, a
            domestic deck). Check them against how we build and change anything that&rsquo;s different.
          </p>
          <p className={styles.where}>
            <strong>To put it in front of a customer:</strong> set a presenter product&rsquo;s{' '}
            <em>Calculator Type</em> to &ldquo;Deck calculator&rdquo;.
          </p>

          <h4 className={styles.sub}>How we build</h4>
          <div className={styles.rules}>
            {RULES.map(([k, a, b, why]) => (
              <label key={k}>
                {a}
                <span className={styles.numField}>{num(spec.rules[k], v => rule(k, v), a, k === 'bracesPerBracedPile' ? 0.1 : 1)}<em>{b}</em></span>
                {why && <em>{why}</em>}
              </label>
            ))}
          </div>

          {members('joists', 'Joists', 'Spans (mm)')}
          <p className={styles.note}>How far each joist size spans at {spec.rules.joistSpacingMm}mm centres. Bearers are spaced so no joist goes further.</p>
          {members('bearers', 'Bearers', 'Pile spacing (mm)')}
          <p className={styles.note}>How far each bearer size spans between piles. Piles go no further apart than this, or {spec.rules.maxPileSpacingMm}mm.</p>
          <div className={styles.rules}>
            <label>Joist to use unless changed
              <select value={spec.defaultJoist} onChange={e => set({ defaultJoist: e.target.value })}>
                {spec.joists.map(j => <option key={j.size} value={j.size}>{j.size}</option>)}
              </select>
            </label>
            <label>Bearer to use unless changed
              <select value={spec.defaultBearer} onChange={e => set({ defaultBearer: e.target.value })}>
                {spec.bearers.map(b => <option key={b.size} value={b.size}>{b.size}</option>)}
              </select>
            </label>
          </div>

          <h4 className={styles.sub}>Piles</h4>
          <div className={styles.rules}>
            <label>Called
              <input value={spec.pile.label} onChange={e => set({ pile: { ...spec.pile, label: e.target.value } })} />
            </label>
            <label>Size
              <span className={styles.numField}>{num(spec.pile.sizeMm, v => set({ pile: { ...spec.pile, sizeMm: v } }), 'Pile size')}<em>mm square</em></span>
            </label>
          </div>
          <div className={own.table}>
            <div className={own.headRow}><div>Length (mm)</div><div>Product</div><div /></div>
            {spec.pile.lengths.map((l, i) => (
              <div key={i} className={own.rowPile}>
                {num(l.mm, v => set({ pile: { ...spec.pile, lengths: spec.pile.lengths.map((x, n) => (n === i ? { ...x, mm: v } : x)) } }), 'Pile length')}
                {pick(l.productId, id => set({ pile: { ...spec.pile, lengths: spec.pile.lengths.map((x, n) => (n === i ? { ...x, productId: id } : x)) } }))}
                <button type="button" className={own.x} aria-label="Remove" onClick={() => set({ pile: { ...spec.pile, lengths: spec.pile.lengths.filter((_, n) => n !== i) } })}>✕</button>
              </div>
            ))}
          </div>
          <button type="button" className={styles.reset}
            onClick={() => set({ pile: { ...spec.pile, lengths: [...spec.pile.lengths, { mm: 0, productId: null }] } })}>+ A pile length</button>

          <h4 className={styles.sub}>Other parts</h4>
          <div className={styles.parts}>
            {Object.entries(spec.components).map(([k, c]) => (
              <label key={k}>{c.label}
                <div>{pick(c.productId, id => set({ components: { ...spec.components, [k]: { ...c, productId: id } } }))}</div>
              </label>
            ))}
          </div>

          <h4 className={styles.sub}>Decking</h4>
          <p className={styles.note}>
            Ekodeck is priced off the colour picked, matched by name on the Price List, unless a product is picked here.
            The others: the board as bought in its length, and screws so many to a joist.
          </p>
          <div className={own.table}>
            <div className={own.headRowBoard}><div>Name</div><div>Width</div><div>Gap</div><div>Thick</div><div>Length</div><div>Joists</div><div>Screws/joist</div><div>Per pack</div><div /></div>
            {spec.boards.map((b, i) => (
              <div key={b.key} className={own.boardBlock}>
                <div className={own.rowBoard}>
                  <input aria-label="Decking name" value={b.label} onChange={e => row('boards', i, { label: e.target.value })} />
                  {num(b.widthMm, v => row('boards', i, { widthMm: v }), 'Board width')}
                  {num(b.gapMm, v => row('boards', i, { gapMm: v }), 'Gap')}
                  {num(b.thicknessMm, v => row('boards', i, { thicknessMm: v }), 'Thickness')}
                  {num(b.lengthMm, v => row('boards', i, { lengthMm: v }), 'Length')}
                  {num(b.joistSpacingMm, v => row('boards', i, { joistSpacingMm: v }), 'Joist spacing')}
                  {num(b.screwsPerCrossing, v => row('boards', i, { screwsPerCrossing: v }), 'Screws per joist')}
                  {num(b.screwsPerPack, v => row('boards', i, { screwsPerPack: v }), 'Screws per pack')}
                  <button type="button" className={own.x} aria-label="Remove" onClick={() => drop('boards', i)}>✕</button>
                </div>
                <div className={own.boardProducts}>
                  <input aria-label="Decking description" placeholder="Short description" value={b.sub} onChange={e => row('boards', i, { sub: e.target.value })} />
                  <div>{pick(b.productId, id => row('boards', i, { productId: id }))}</div>
                  <div>{pick(b.fixingProductId, id => row('boards', i, { fixingProductId: id }))}</div>
                </div>
              </div>
            ))}
          </div>
          <button type="button" className={styles.reset}
            onClick={() => set({ boards: [...spec.boards, { key: `board-${Date.now().toString(36)}`, label: 'New decking', sub: '', kind: 'timber', widthMm: 140, gapMm: 4, thicknessMm: 32, lengthMm: 4800, joistSpacingMm: 450, productId: null, fixingProductId: null, screwsPerCrossing: 2, screwsPerPack: 500 }] })}>
            + A decking
          </button>

          <h4 className={styles.sub}>Labour</h4>
          <div className={styles.rules}>
            {[['perM2', 'Deck build, charged', '$ per m²'], ['costPerM2', 'Costs us', '$ per m²'], ['perPile', 'Each pile, charged', '$'], ['costPerPile', 'Costs us', '$ per pile']].map(([k, a, b]) => (
              <label key={k}>{a}
                <span className={styles.numField}>{num(spec.labour[k], v => set({ labour: { ...spec.labour, [k]: v } }), a, 0.01)}<em>{b}</em></span>
              </label>
            ))}
          </div>

          <h4 className={styles.sub}>Demolishing an old deck</h4>
          <div className={styles.rules}>
            {[['perM2', 'Demolish and remove, charged', '$ per m²'], ['costPerM2', 'Costs us', '$ per m²']].map(([k, a, b]) => (
              <label key={k}>{a}
                <span className={styles.numField}>{num(spec.demolition[k], v => set({ demolition: { ...spec.demolition, [k]: v } }), `Demolition ${a}`, 0.01)}<em>{b}</em></span>
              </label>
            ))}
          </div>

          <h4 className={styles.sub}>Skip bins for the old deck</h4>
          <div className={styles.rules}>
            <label>Waste
              <span className={styles.numField}>{num(spec.disposal.wastePerM2, v => set({ disposal: { ...spec.disposal, wastePerM2: v } }), 'Waste per m²', 0.05)}<em>m³ per m² of old deck</em></span>
              <em>The smallest bin that holds it is offered</em>
            </label>
          </div>
          <div className={own.table}>
            <div className={own.headRowBin}><div>Size (m³)</div><div>Charged $</div><div>Costs us $</div><div>Or a Price List product</div><div /></div>
            {spec.disposal.bins.map((b, i) => {
              const bin = patch => set({ disposal: { ...spec.disposal, bins: spec.disposal.bins.map((x, n) => (n === i ? { ...x, ...patch } : x)) } });
              return (
                <div key={b.id} className={own.rowBin}>
                  {num(b.m3, v => bin({ m3: v }), 'Bin size')}
                  {num(b.price, v => bin({ price: v }), 'Bin price', 0.01)}
                  {num(b.cost, v => bin({ cost: v }), 'Bin cost', 0.01)}
                  {pick(b.productId, id => bin({ productId: id }))}
                  <button type="button" className={own.x} aria-label="Remove" onClick={() => set({ disposal: { ...spec.disposal, bins: spec.disposal.bins.filter((_, n) => n !== i) } })}>✕</button>
                </div>
              );
            })}
          </div>
          <button type="button" className={styles.reset}
            onClick={() => set({ disposal: { ...spec.disposal, bins: [...spec.disposal.bins, { id: `bin-${Date.now().toString(36)}`, m3: 0, price: 0, cost: 0, productId: null }] } })}>+ A bin size</button>

          <h4 className={styles.sub}>Staining or oiling (timber decking)</h4>
          <div className={styles.rules}>
            {[['perM2', 'Stain or oil, charged', '$ per m² of decking'], ['costPerM2', 'Costs us', '$ per m²']].map(([k, a, b]) => (
              <label key={k}>{a}
                <span className={styles.numField}>{num(spec.painting[k], v => set({ painting: { ...spec.painting, [k]: v } }), `Staining ${a}`, 0.01)}<em>{b}</em></span>
              </label>
            ))}
          </div>

          {error && <p className={styles.error}>{error}</p>}
          {msg && <p className={styles.ok}>{msg}</p>}
          <div className={styles.actions}>
            <button type="button" className={styles.reset} onClick={() => set(readDeckSpec(DEFAULT_DECK_SPEC))}>Back to the starting figures</button>
            <button type="button" className={styles.save} disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      ))}
    </div>
  );
}
