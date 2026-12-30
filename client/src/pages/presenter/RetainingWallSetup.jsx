import { useState, useEffect } from 'react';
import api from '../../lib/api';
import { readWallSpec, DEFAULT_WALL_SPEC, productForLength } from './retainingWall';
import InstallPhotoPreview from '../../components/calc/InstallPhotoPreview';
import ProductPick from '../../components/calc/ProductPick';
import styles from './PalingFenceSetup.module.css';
import own from './DeckSetup.module.css';

// How we build a retaining wall, written down where it can be changed (Kyle,
// 30/12/2026). The Retaining wall calculator reads every figure here: which
// post for which height and how far apart, how deep they go, the rails and
// their lengths, the drainage, labour, the extras, and which Price List
// product each part is.
//
// Kyle, 31/12/2026: post centres go by the wall's height, not the post; the
// top caps; digging out behind the wall and taking the spoil away.

const RULES = [
  ['embedPerHeight', 'Posts go into the ground', '× the height out of it', 'Added to the height to choose the post length', 0.1],
  ['minEmbedMm', 'And at least', 'mm into the ground'],
  ['consentOverMm', 'Warn consent may be needed over', 'mm high', 'Or whenever something is above the wall'],
  ['railDepthMm', 'Each rail covers', 'mm of the wall\u2019s height', 'Rows of rails = the height ÷ this, rounded up'],
  ['railThickMm', 'Rails are', 'mm thick'],
  ['screwsPerRailPerPost', 'Screws', 'per rail at each post'],
  ['concreteBagsPerPost', 'Concrete', 'bags per post'],
  ['drainageDepthMm', 'Drainage metal', 'mm deep behind the wall', 'From the bottom up to the underside of the top rail'],
  ['topsoilMm', 'Topsoil', 'mm over the metal'],
  ['batterRatio', 'A slope cut back is battered', 'across for 1 up', 'The face left at the back of the cut-back, to tie into the slope. Goes on the excavation', 0.1],
];

const LABOUR = [
  ['perPost', 'costPerPost', 'Each post', 'per post', 'Digging, setting and concreting'],
  ['perRailMetre', 'costPerRailMetre', 'Rails', 'per metre of rail', 'Cutting and screwing on'],
  ['perDrainMetre', 'costPerDrainMetre', 'Drainage', 'per metre of wall', 'Filter cloth, coil drain, metal and topsoil'],
  ['perCapMetre', 'costPerCapMetre', 'Top cap', 'per metre of cap', 'When a top cap is asked for'],
  ['perM2', 'costPerM2', 'Anything else', 'per m² of wall face', ''],
];

const EXTRAS = [
  ['demolition', 'Demolishing an old retaining wall', '$ per m² of old wall face'],
  ['painting', 'Painting or staining', '$ per m² of wall face'],
  ['sculpting', 'Land sculpting', '$ per m²'],
  ['lawn', 'Sowing new lawn seed', '$ per m²'],
];

export default function RetainingWallSetup() {
  const [spec, setSpec] = useState(() => readWallSpec(null));
  const [products, setProducts] = useState([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      api.get('/settings/retaining-wall').then(r => r.data).catch(() => ({})),
      api.get('/products').then(r => r.data).catch(() => []),
    ]).then(([stored, list]) => { setSpec(readWallSpec(stored)); setProducts(list); })
      .finally(() => setLoading(false));
  }, []);

  const set = patch => { setMsg(''); setSpec(s => ({ ...s, ...patch })); };
  const rule = (k, v) => set({ rules: { ...spec.rules, [k]: v } });
  const postRow = (i, patch) => set({ posts: spec.posts.map((p, n) => (n === i ? { ...p, ...patch } : p)) });
  const bandRow = (i, patch) => set({ spacing: spec.spacing.map((b, n) => (n === i ? { ...b, ...patch } : b)) });
  const capRow = (i, patch) => set({ caps: spec.caps.map((c, n) => (n === i ? { ...c, ...patch } : c)) });

  // Each post's install photo (Kyle, 31/12/2026): the quote line's thumbnail,
  // kept on a product of its own off the Price List like the fence's. The
  // technical drawing goes on the quote from the calculator, so none to upload.
  const [uploading, setUploading] = useState('');
  const [previews, setPreviews] = useState({});
  async function uploadPhoto(i, file) {
    if (!file) return;
    const p = spec.posts[i];
    setUploading(p.key); setError(''); setMsg('');
    try {
      const data = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(new Error('Could not read that file'));
        r.readAsDataURL(file);
      });
      const fields = {
        name: `Retaining wall, ${p.label}: calculator pictures`,
        category: 'Calculator pictures', unit: 'each', unit_price: 0, cost_price: 0, is_active: false, media_base64: data,
      };
      let id = p.mediaProductId;
      if (id) await api.put(`/products/${id}`, fields);
      else {
        id = (await api.post('/products', fields)).data.id;
        // Off the Price List: it's only here for its picture.
        await api.put(`/products/${id}`, { ...fields, media_base64: undefined });
      }
      setPreviews(v => ({ ...v, [p.key]: data }));
      postRow(i, { mediaProductId: id, hasPhoto: true });
      setMsg('Uploaded. Save to keep it with the calculator.');
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Could not upload that');
    } finally { setUploading(''); }
  }

  async function save() {
    setSaving(true); setError(''); setMsg('');
    try {
      await api.put('/settings/retaining-wall', spec);
      setMsg('Saved. The Retaining wall calculator uses this from the next wall on.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save that');
    } finally { setSaving(false); }
  }

  const num = (value, onChange, label, step = 1) => (
    <input type="number" min="0" step={step} aria-label={label} className={own.num} value={value}
      onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
  );
  const pick = (value, onChange, placeholder = 'Pick from the Price List') => (
    <ProductPick value={value} products={products} onChange={p => onChange(p?.id || p || null)} placeholder={placeholder} />
  );

  return (
    <div className={styles.card}>
      <button type="button" className={styles.head} onClick={() => setOpen(o => !o)}>
        <span>
          <strong>Retaining Wall Calculator</strong>
          <em>Timber pole walls: posts and centres by height, rails, top caps, drainage, labour and extras, and which Price List item each part is</em>
        </span>
        <span className={styles.chev}>{open ? '▾' : '▸'}</span>
      </button>

      {open && (loading ? <p className={styles.note}>Loading…</p> : (
        <div className={styles.body} data-testid="wall-setup">
          <p className={styles.note}>
            The figures it starts with are starting points, not an engineered design. Check them against how we build and
            change anything that&rsquo;s different.
          </p>
          <p className={styles.where}>
            <strong>To put it in front of a customer:</strong> set a presenter product&rsquo;s{' '}
            <em>Calculator Type</em> to &ldquo;Retaining wall calculator&rdquo;.
          </p>

          <h4 className={styles.sub}>How we build</h4>
          <div className={styles.rules}>
            {RULES.map(([k, a, b, why, step]) => (
              <label key={k}>
                {a}
                <span className={styles.numField}>{num(spec.rules[k], v => rule(k, v), a, step || 1)}<em>{b}</em></span>
                {why && <em>{why}</em>}
              </label>
            ))}
          </div>

          <h4 className={styles.sub}>Posts by height</h4>
          <p className={styles.note}>
            The first post whose height it&rsquo;s within is used, bought in the shortest length that covers the height
            and the depth in the ground. A length with no product picked is matched to the Price List product with its
            Bunnings code in the SKU or name.
          </p>
          {spec.posts.map((p, i) => (
            <div key={p.key} className={own.boardBlock} data-testid={`wall-post-${p.key}`}>
              <div className={styles.rules}>
                <label>Called
                  <input aria-label="Post name" value={p.label} onChange={e => postRow(i, { label: e.target.value })} />
                </label>
                <label>For walls up to
                  <span className={styles.numField}>{num(p.upToMm, v => postRow(i, { upToMm: v }), `${p.label} up to`)}<em>mm high</em></span>
                </label>
                <label>Size
                  <span className={styles.numField}>{num(p.sizeMm, v => postRow(i, { sizeMm: v }), `${p.label} size`)}<em>mm, {p.shape === 'square' ? 'square' : 'small end diameter'}</em></span>
                </label>
              </div>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize: 13, margin: '4px 0 8px' }} data-testid={`wall-photo-${p.key}`}>
                <InstallPhotoPreview productId={p.mediaProductId} local={previews[p.key]} label={`${p.label} install photo`} />
                <label style={{ cursor: 'pointer' }}>
                  📷 {uploading === p.key ? 'Uploading…' : p.mediaProductId ? 'Install photo ✓ (replace)' : 'Add the install photo'}
                  <input type="file" accept="image/*" hidden aria-label={`${p.label} install photo`} onChange={e => uploadPhoto(i, e.target.files?.[0])} />
                </label>
                <em style={{ color: '#64748b' }}>The thumbnail on the quote line for walls on this post</em>
              </div>
              <div className={own.table}>
                <div className={own.headRowBin}><div>Length (mm)</div><div>Bunnings code</div><div /><div>Product</div><div /></div>
                {p.lengths.map((l, n) => {
                  const len = patch => postRow(i, { lengths: p.lengths.map((x, k) => (k === n ? { ...x, ...patch } : x)) });
                  const found = !l.productId ? productForLength(l, products) : null;
                  return (
                    <div key={n} className={own.rowBin}>
                      {num(l.mm, v => len({ mm: v }), `${p.label} length`)}
                      <input aria-label="Bunnings code" value={l.code} onChange={e => len({ code: e.target.value })} />
                      <span />
                      {pick(l.productId, id => len({ productId: id }), found ? `Matched by code: ${found.name}` : 'No product with this code: pick one')}
                      <button type="button" className={own.x} aria-label="Remove length" onClick={() => postRow(i, { lengths: p.lengths.filter((_, k) => k !== n) })}>✕</button>
                    </div>
                  );
                })}
              </div>
              <button type="button" className={styles.reset} onClick={() => postRow(i, { lengths: [...p.lengths, { mm: 0, code: '', productId: null }] })}>+ A length</button>
            </div>
          ))}

          <h4 className={styles.sub}>Post centres by height</h4>
          <p className={styles.note}>How far apart the posts go, by how high the run is, whichever post it is. The first row it&rsquo;s within is used.</p>
          <div className={own.table} data-testid="wall-spacing">
            <div className={own.headRow}><div>Walls up to (mm)</div><div>Centres (mm)</div><div /></div>
            {spec.spacing.map((b, i) => (
              <div key={i} className={own.rowPile}>
                {num(b.upToMm, v => bandRow(i, { upToMm: v }), 'Centres for walls up to')}
                {num(b.mm, v => bandRow(i, { mm: v }), 'Post centres')}
                <button type="button" className={own.x} aria-label="Remove" disabled={spec.spacing.length < 2} onClick={() => set({ spacing: spec.spacing.filter((_, n) => n !== i) })}>✕</button>
              </div>
            ))}
          </div>
          <button type="button" className={styles.reset} onClick={() => set({ spacing: [...spec.spacing, { upToMm: 0, mm: 1000 }] })}>+ A height</button>

          <h4 className={styles.sub}>Rails</h4>
          <div className={styles.rules}>
            <label>Called
              <input aria-label="Rail name" value={spec.rail.label} onChange={e => set({ rail: { ...spec.rail, label: e.target.value } })} />
            </label>
          </div>
          <p className={styles.note}>Cut from these lengths, buying whichever mix wastes least, with every joint on a post.</p>
          <div className={own.table}>
            <div className={own.headRow}><div>Length (mm)</div><div>Product</div><div /></div>
            {spec.rail.lengths.map((l, i) => (
              <div key={i} className={own.rowPile}>
                {num(l.mm, v => set({ rail: { ...spec.rail, lengths: spec.rail.lengths.map((x, n) => (n === i ? { ...x, mm: v } : x)) } }), 'Rail length')}
                {pick(l.productId, id => set({ rail: { ...spec.rail, lengths: spec.rail.lengths.map((x, n) => (n === i ? { ...x, productId: id } : x)) } }))}
                <button type="button" className={own.x} aria-label="Remove" onClick={() => set({ rail: { ...spec.rail, lengths: spec.rail.lengths.filter((_, n) => n !== i) } })}>✕</button>
              </div>
            ))}
          </div>
          <button type="button" className={styles.reset} onClick={() => set({ rail: { ...spec.rail, lengths: [...spec.rail.lengths, { mm: 0, productId: null }] } })}>+ A rail length</button>

          <h4 className={styles.sub}>Top caps</h4>
          <p className={styles.note}>When a top cap is asked for: wide enough to cover the post and the rail behind it. Each covers the posts ticked, cut from its lengths with the joints on a post.</p>
          {spec.caps.map((c, i) => (
            <div key={c.key} className={own.boardBlock} data-testid={`wall-cap-${c.key}`}>
              <div className={styles.rules}>
                <label>Called
                  <input aria-label="Cap name" value={c.label} onChange={e => capRow(i, { label: e.target.value })} />
                </label>
                <label>Width
                  <span className={styles.numField}>{num(c.widthMm, v => capRow(i, { widthMm: v }), `${c.label} width`)}<em>mm</em></span>
                </label>
                <label>Thickness
                  <span className={styles.numField}>{num(c.thickMm, v => capRow(i, { thickMm: v }), `${c.label} thickness`)}<em>mm</em></span>
                </label>
                <label>On
                  <span style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    {spec.posts.map(p => (
                      <span key={p.key} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                        <input type="checkbox" aria-label={`${c.label} on ${p.label}`} checked={c.posts.includes(p.key)}
                          onChange={e => capRow(i, { posts: e.target.checked ? [...c.posts, p.key] : c.posts.filter(k => k !== p.key) })} />
                        {p.short}
                      </span>
                    ))}
                  </span>
                </label>
              </div>
              <div className={own.table}>
                <div className={own.headRow}><div>Length (mm)</div><div>Product</div><div /></div>
                {c.lengths.map((l, n) => (
                  <div key={n} className={own.rowPile}>
                    {num(l.mm, v => capRow(i, { lengths: c.lengths.map((x, k) => (k === n ? { ...x, mm: v } : x)) }), `${c.label} length`)}
                    {pick(l.productId, id => capRow(i, { lengths: c.lengths.map((x, k) => (k === n ? { ...x, productId: id } : x)) }))}
                    <button type="button" className={own.x} aria-label="Remove" onClick={() => capRow(i, { lengths: c.lengths.filter((_, k) => k !== n) })}>✕</button>
                  </div>
                ))}
              </div>
              <button type="button" className={styles.reset} onClick={() => capRow(i, { lengths: [...c.lengths, { mm: 0, productId: null }] })}>+ A length</button>
            </div>
          ))}

          <h4 className={styles.sub}>Screws, concrete and drainage</h4>
          <div className={styles.parts}>
            {Object.entries(spec.components).map(([k, c]) => (
              <label key={k} data-testid={`wall-part-${k}`}>{c.label}
                <div>{pick(c.productId, id => set({ components: { ...spec.components, [k]: { ...c, productId: id } } }))}</div>
                {k === 'screw' && <span className={styles.numField}>{num(c.perPack, v => set({ components: { ...spec.components, screw: { ...c, perPack: v } } }), 'Screws per box')}<em>screws in a box</em></span>}
                {k === 'cloth' && <span className={styles.numField}>{num(c.perPackM2, v => set({ components: { ...spec.components, cloth: { ...c, perPackM2: v } } }), 'Cloth per roll')}<em>m² a roll (0: by the m²)</em></span>}
                {k === 'drain' && <span className={styles.numField}>{num(c.perCoilM, v => set({ components: { ...spec.components, drain: { ...c, perCoilM: v } } }), 'Drain per coil')}<em>m a coil (0: by the metre)</em></span>}
              </label>
            ))}
            <label>Picture on the quote line, when the post has no install photo
              <div>{pick(spec.mediaProductId, id => set({ mediaProductId: id }), 'A product with an install photo; left empty, the post')}</div>
            </label>
          </div>

          <h4 className={styles.sub}>Putting it up</h4>
          <p className={styles.note}>All start blank for Kyle to set. What it costs us is kept apart from what we charge.</p>
          <div className={styles.labourHead}><div /><div>Charged</div><div>Costs us</div><div /></div>
          {LABOUR.map(([k, ck, name, per, note]) => (
            <div key={k} className={styles.labourRow} data-testid={`wall-labour-${k}`}>
              <div className={styles.labourName}><strong>{name}</strong><span>{per}</span></div>
              <span className={styles.numField}>{num(spec.labour[k], v => set({ labour: { ...spec.labour, [k]: v } }), `${name} charged`, 0.01)}<em>$</em></span>
              <span className={styles.numField}>{num(spec.labour[ck], v => set({ labour: { ...spec.labour, [ck]: v } }), `${name} costs us`, 0.01)}<em>$</em></span>
              <div className={styles.labourNote}>{note}</div>
            </div>
          ))}

          {EXTRAS.map(([k, title, unit]) => (
            <div key={k}>
              <h4 className={styles.sub}>{title}</h4>
              <div className={styles.rules}>
                <label>Charged
                  <span className={styles.numField}>{num(spec[k].perM2, v => set({ [k]: { ...spec[k], perM2: v } }), `${title} charged`, 0.01)}<em>{unit}</em></span>
                </label>
                <label>Costs us
                  <span className={styles.numField}>{num(spec[k].costPerM2, v => set({ [k]: { ...spec[k], costPerM2: v } }), `${title} costs us`, 0.01)}<em>{unit}</em></span>
                </label>
                <label data-testid={`wall-${k}-product`}>Or a Price List product
                  {pick(spec[k].productId, id => set({ [k]: { ...spec[k], productId: id } }))}
                  <em>Its price per m², cost and picture go on the quote line in place of the rates</em>
                </label>
              </div>
              {k === 'demolition' && (
                <>
                  <h4 className={styles.sub}>Skip bins for the old wall</h4>
                  <div className={styles.rules}>
                    <label>Waste
                      <span className={styles.numField}>{num(spec.disposal.wastePerM2, v => set({ disposal: { ...spec.disposal, wastePerM2: v } }), 'Waste per m²', 0.05)}<em>m³ per m² of old wall</em></span>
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
                </>
              )}
            </div>
          ))}

          {[['excavation', 'Excavating behind the wall', 'Digging out for the coil drain and drainage metal: the wall\u2019s face × the drainage depth'],
            ['spoil', 'Removing the spoil', 'Taking what was dug out away']].map(([k, title, why]) => (
            <div key={k}>
              <h4 className={styles.sub}>{title}</h4>
              <div className={styles.rules}>
                <label>Charged
                  <span className={styles.numField}>{num(spec[k].perM3, v => set({ [k]: { ...spec[k], perM3: v } }), `${title} charged`, 0.01)}<em>$ per m³</em></span>
                  <em>{why}</em>
                </label>
                <label>Costs us
                  <span className={styles.numField}>{num(spec[k].costPerM3, v => set({ [k]: { ...spec[k], costPerM3: v } }), `${title} costs us`, 0.01)}<em>$ per m³</em></span>
                </label>
                <label data-testid={`wall-${k}-product`}>Or a Price List product
                  {pick(spec[k].productId, id => set({ [k]: { ...spec[k], productId: id } }))}
                  <em>Its price per m³, cost and picture go on the quote line in place of the rates</em>
                </label>
              </div>
            </div>
          ))}

          {error && <p className={styles.error}>{error}</p>}
          {msg && <p className={styles.ok}>{msg}</p>}
          <div className={styles.actions}>
            <button type="button" className={styles.reset} onClick={() => set(readWallSpec(DEFAULT_WALL_SPEC))}>Back to the starting figures</button>
            <button type="button" className={styles.save} disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      ))}
    </div>
  );
}
