import { useState, useEffect } from 'react';
import api from '../../lib/api';
import { readDeckSpec, DEFAULT_DECK_SPEC, DECK_GROUPS } from './deckBuild';
import ProductPick from '../../components/calc/ProductPick';
import InstallPhotoPreview from '../../components/calc/InstallPhotoPreview';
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
  ['joistSpacingMm', 'Joists at', 'mm centres', 'Under decking thinner than the next figure'],
  ['thickBoardMm', 'Decking this thick or more', 'mm', 'Gets joists at the wider spacing'],
  ['thickJoistSpacingMm', 'Joists under thick decking at', 'mm centres'],
  ['maxPileSpacingMm', 'Piles at most', 'mm apart along a bearer', 'Never further than the bearer can span either'],
  ['pileEmbedMm', 'Piles go', 'mm into the ground', 'Added to the height to choose the pile length'],
  ['concreteBagsPerPile', 'Concrete', 'bags per pile'],
  ['bracedOverMm', 'Brace piles taller than', 'mm above ground'],
  ['bracesPerBracedPile', 'Braces', 'per braced pile (0.5 = one between two)'],
  ['hangersPerJoist', 'Joist hangers', 'per joist'],
  ['fixingsPerCrossing', 'Joist to bearer', 'fixings where they cross'],
  ['fixingsPerPile', 'Bearer to pile', 'fixings per pile'],
  ['frameScrewEveryMm', 'Picture frame boards screwed every', 'mm', 'Where a frame board lies along a joist rather than across them'],
  ['timberWastePct', 'Framing timber bought by the metre', '% over-order'],
  ['deckingOffcutPct', 'Timber decking: offcut allowance', '% on top', 'Ordered and charged to the customer, as the offcuts are used on the job'],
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

  // A deck photo for a decking (Kyle, 2/1/2027): kept on a product of its own
  // off the Price List, as the fence's and retaining wall's install photos are.
  const [uploading, setUploading] = useState('');
  const [previews, setPreviews] = useState({});
  async function uploadPhoto(i, file) {
    if (!file) return;
    const b = spec.boards[i];
    setUploading(b.key); setError(''); setMsg('');
    try {
      const data = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(new Error('Could not read that file'));
        r.readAsDataURL(file);
      });
      const fields = {
        name: `Deck, ${b.label}: calculator pictures`,
        category: 'Calculator pictures', unit: 'each', unit_price: 0, cost_price: 0, is_active: false, media_base64: data,
      };
      let id = b.mediaProductId;
      if (id) await api.put(`/products/${id}`, fields);
      else {
        id = (await api.post('/products', fields)).data.id;
        // Off the Price List: it's only here for its picture.
        await api.put(`/products/${id}`, { ...fields, media_base64: undefined });
      }
      setPreviews(v => ({ ...v, [b.key]: data }));
      setSpec(s => ({ ...s, boards: s.boards.map(x => (x.key === b.key ? { ...x, mediaProductId: id } : x)) }));
      setMsg('Uploaded. Save to keep it with the calculator.');
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Could not upload that');
    } finally { setUploading(''); }
  }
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

  const timberRow = (i, patch) => set({ timber: spec.timber.map((t, n) => (n === i ? { ...t, ...patch } : t)) });
  const bearerRow = (i, patch) => set({ bearers: spec.bearers.map((b, n) => (n === i ? { ...b, ...patch } : b)) });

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

          <h4 className={styles.sub}>Framing timber</h4>
          <p className={styles.note}>
            The sizes joists and bearers are cut from, and the lengths each comes in. The cutting list buys whichever
            mix of lengths costs least for the pieces a deck needs, by the Price List products here.
          </p>
          <div className={own.table}>
            <div className={own.headRowTimber}><div>Size</div><div>Depth</div><div>Width</div><div>Lengths (mm) and their products</div><div /></div>
            {spec.timber.map((t, i) => (
              <div key={i} className={own.rowTimber}>
                <input aria-label="Timber size" value={t.size} onChange={e => timberRow(i, { size: e.target.value })} />
                {num(t.depthMm, v => timberRow(i, { depthMm: v }), 'Depth mm')}
                {num(t.widthMm, v => timberRow(i, { widthMm: v }), 'Width mm')}
                <div>
                  {t.lengths.map((l, n) => (
                    <div key={n} className={own.rowPile}>
                      {num(l.mm, v => timberRow(i, { lengths: t.lengths.map((x, k) => (k === n ? { ...x, mm: v } : x)) }), `${t.size} length`)}
                      {pick(l.productId, id => timberRow(i, { lengths: t.lengths.map((x, k) => (k === n ? { ...x, productId: id } : x)) }))}
                      <button type="button" className={own.x} aria-label="Remove length" onClick={() => timberRow(i, { lengths: t.lengths.filter((_, k) => k !== n) })}>✕</button>
                    </div>
                  ))}
                  <button type="button" className={styles.reset} onClick={() => timberRow(i, { lengths: [...t.lengths, { mm: 0, productId: null }] })}>+ A length</button>
                </div>
                <button type="button" className={own.x} aria-label="Remove" onClick={() => drop('timber', i)}>✕</button>
              </div>
            ))}
          </div>
          <button type="button" className={styles.reset}
            onClick={() => set({ timber: [...spec.timber, { size: '', depthMm: 150, widthMm: 50, lengths: [{ mm: 4800, productId: null }, { mm: 6000, productId: null }] }] })}>
            + A size
          </button>

          <h4 className={styles.sub}>Joists</h4>
          <div className={styles.rules}>
            <label>Joists are
              <select value={spec.joist.size} onChange={e => set({ joist: { ...spec.joist, size: e.target.value } })}>
                {spec.timber.map(t => <option key={t.size} value={t.size}>{t.size}</option>)}
              </select>
            </label>
            <label>Spanning up to
              <span className={styles.numField}>{num(spec.joist.maxSpanMm, v => set({ joist: { ...spec.joist, maxSpanMm: v } }), 'Joist span')}<em>mm at {spec.rules.joistSpacingMm} centres</em></span>
            </label>
            <label>And up to
              <span className={styles.numField}>{num(spec.joist.maxSpanWideMm, v => set({ joist: { ...spec.joist, maxSpanWideMm: v } }), 'Joist span wide')}<em>mm at {spec.rules.thickJoistSpacingMm} centres</em></span>
            </label>
          </div>

          <h4 className={styles.sub}>Bearers</h4>
          <p className={styles.note}>
            The calculator tries each of these on every deck and uses the one that costs least (timber, piles, concrete
            and pile labour) of those that fit under the deck at its height. The salesperson can pick another.
          </p>
          <div className={own.table}>
            <div className={own.headRowBearer}><div>Called</div><div>Timber</div><div>Pieces side by side</div><div>Piles up to (mm apart)</div><div /></div>
            {spec.bearers.map((b, i) => (
              <div key={b.key} className={own.rowBearer}>
                <input aria-label="Bearer name" value={b.label} onChange={e => bearerRow(i, { label: e.target.value })} />
                <select aria-label="Bearer timber" value={b.size} onChange={e => bearerRow(i, { size: e.target.value })}>
                  {spec.timber.map(t => <option key={t.size} value={t.size}>{t.size}</option>)}
                </select>
                {num(b.ply, v => bearerRow(i, { ply: v }), 'Bearer ply')}
                {num(b.maxSpanMm, v => bearerRow(i, { maxSpanMm: v }), 'Bearer span')}
                <button type="button" className={own.x} aria-label="Remove" onClick={() => drop('bearers', i)}>✕</button>
              </div>
            ))}
          </div>
          <button type="button" className={styles.reset}
            onClick={() => set({ bearers: [...spec.bearers, { key: `bearer-${Date.now().toString(36)}`, label: 'New bearer', size: spec.timber[0]?.size || '', ply: 1, maxSpanMm: 1200 }] })}>
            + A bearer
          </button>
          <p className={styles.note}>Piles also go no further apart than {spec.rules.maxPileSpacingMm}mm, whatever the bearer.</p>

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
            Asked as composite, pine or hardwood first, then which. Ekodeck is priced off the colour picked, matched by
            name on the Price List, unless a product is picked here, and charged by the length. The others are bought in random lengths and charged by the linear metre, with the offcut allowance on top, so their product&rsquo;s price is a metre&rsquo;s (the length here only lays out the board joints), with
            screws so many a board at each joist. Joist spacing follows the thickness. The picture on each answer, and the
            quote line&rsquo;s thumbnail, is the deck photo uploaded here; without one, the decking product&rsquo;s own picture,
            then the Sales Presenter category under Landscaping › Decking with the <em>Picture</em> word in its name.
            The decking product&rsquo;s brochure goes on the quote either way.
          </p>
          <div className={own.table}>
            <div className={own.headRowBoard}><div>Name</div><div>Width</div><div>Gap</div><div>Thick</div><div>Length</div><div>Group</div><div>Screws/joist</div><div>Per box</div><div /></div>
            {spec.boards.map((b, i) => (
              <div key={b.key} className={own.boardBlock}>
                <div className={own.rowBoard}>
                  <input aria-label="Decking name" value={b.label} onChange={e => row('boards', i, { label: e.target.value })} />
                  {num(b.widthMm, v => row('boards', i, { widthMm: v }), 'Board width')}
                  {num(b.gapMm, v => row('boards', i, { gapMm: v }), 'Gap')}
                  {num(b.thicknessMm, v => row('boards', i, { thicknessMm: v }), 'Thickness')}
                  {num(b.lengthMm, v => row('boards', i, { lengthMm: v }), 'Length')}
                  <select aria-label="Decking group" value={b.group} onChange={e => row('boards', i, { group: e.target.value })}>
                    {DECK_GROUPS.map(g => <option key={g.key} value={g.key}>{g.label.replace(' decking', '')}</option>)}
                  </select>
                  {num(b.screwsPerCrossing, v => row('boards', i, { screwsPerCrossing: v }), 'Screws per joist')}
                  {num(b.screwsPerPack, v => row('boards', i, { screwsPerPack: v }), 'Screws per pack')}
                  <button type="button" className={own.x} aria-label="Remove" onClick={() => drop('boards', i)}>✕</button>
                </div>
                <div className={own.boardProducts}>
                  <input aria-label="Decking description" placeholder="Short description" value={b.sub} onChange={e => row('boards', i, { sub: e.target.value })} />
                  <input aria-label="Picture word" placeholder="Picture: e.g. kwila" value={b.match} onChange={e => row('boards', i, { match: e.target.value })} />
                  <div>{pick(b.productId, id => row('boards', i, { productId: id }))}</div>
                  <div>{pick(b.fixingProductId, id => row('boards', i, { fixingProductId: id }))}</div>
                </div>
                <div className={own.boardPhoto} data-testid={`deck-photo-${b.key}`}>
                  <InstallPhotoPreview productId={b.mediaProductId} local={previews[b.key]} label={`${b.label} deck photo`} />
                  <label className={styles.reset}>
                    {uploading === b.key ? 'Uploading…' : b.mediaProductId ? 'Change the deck photo' : 'Upload a deck photo'}
                    <input type="file" accept="image/*" hidden aria-label={`${b.label} deck photo`}
                      disabled={!!uploading} onChange={e => uploadPhoto(i, e.target.files?.[0])} />
                  </label>
                  {b.mediaProductId && (
                    <button type="button" className={styles.reset} onClick={() => row('boards', i, { mediaProductId: null })}>Use the product&rsquo;s picture</button>
                  )}
                </div>
              </div>
            ))}
          </div>
          <button type="button" className={styles.reset}
            onClick={() => set({ boards: [...spec.boards, { key: `board-${Date.now().toString(36)}`, group: 'hardwood', label: 'New decking', sub: '', kind: 'timber', widthMm: 140, gapMm: 5, thicknessMm: 19, lengthMm: 5400, match: '', productId: null, fixingProductId: null, screwsPerCrossing: 2, screwsPerPack: 500 }] })}>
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
            <label data-testid="deck-demolition-product">Or a Price List product
              {pick(spec.demolition.productId, id => set({ demolition: { ...spec.demolition, productId: id } }))}
              <em>Its price per m², cost and picture go on the quote line in place of the rates above</em>
            </label>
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
            <label data-testid="deck-painting-product">Or a Price List product
              {pick(spec.painting.productId, id => set({ painting: { ...spec.painting, productId: id } }))}
              <em>Its price per m², cost and picture go on the quote line in place of the rates above</em>
            </label>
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
