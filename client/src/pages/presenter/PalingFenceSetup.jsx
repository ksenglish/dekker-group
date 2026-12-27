import { useState, useEffect } from 'react';
import api from '../../lib/api';
import { readSpec, DEFAULT_SPEC, newGate, STYLE_KEYS } from './palingFence';
import ProductPick from '../../components/calc/ProductPick';
import styles from './PalingFenceSetup.module.css';

// How we build a fence, written down where it can be changed. The Fence
// Calculator (Kyle, 27/12/2026; it was the Timber Paling Fence Calculator):
// timber paling below, then the other styles, taking an old fence out, skip
// bins and painting.
//
// What follows is how the timber paling part came to be.
//
// The calculator does the arithmetic; this says what the arithmetic is about.
// Post spacing, how deep they go, bags of concrete each, how many rails a
// height takes, what a paling covers, and which Price List item is the post,
// the rail, the paling, the cap and the concrete.
//
// All of it changes. A supplier swaps a paling, concrete goes up, somebody
// decides a 1500 fence gets three rails. None of that should need anybody to
// touch the app, which is the whole reason this page exists.

export default function PalingFenceSetup() {
  const [spec, setSpec] = useState(() => readSpec(null));
  const [products, setProducts] = useState([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      api.get('/settings/paling-fence').then(r => r.data).catch(() => ({})),
      api.get('/products').then(r => r.data).catch(() => []),
    ]).then(([stored, list]) => {
      setSpec(readSpec(stored));
      setProducts(list);
    }).finally(() => setLoading(false));
  }, []);

  const rule = (key, value) => setSpec(s => ({ ...s, rules: { ...s.rules, [key]: value } }));
  const part = (key, productId) =>
    setSpec(s => ({ ...s, components: { ...s.components, [key]: { ...s.components[key], productId } } }));
  const height = (mm, patch) => setSpec(s => ({
    ...s,
    heights: s.heights.map(h => (h.mm === mm ? { ...h, ...patch } : h)),
  }));

  // ── A height's pictures (Kyle, 26/12/2026) ───────────────────────────────
  // The real install photo (the quote line's thumbnail) and the technical
  // drawing (its brochure), kept on a product of their own that's off the
  // Price List, so the quote shows them the way it shows any product's.
  const [uploading, setUploading] = useState('');
  const readFile = file => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Could not read that file'));
    r.readAsDataURL(file);
  });
  // styleKey: one of the other styles' heights; left out, a timber height.
  async function upload(h, kind, file, styleKey = null) {
    if (!file) return;
    setUploading(`${styleKey || ''}${h.mm}-${kind}`); setError('');
    try {
      const data = await readFile(file);
      const fields = {
        name: `${styleKey ? spec.styles[styleKey].label : 'Paling'} fence ${(h.mm / 1000).toFixed(1)}m: calculator pictures`,
        category: 'Calculator pictures', unit: 'each', unit_price: 0, cost_price: 0, is_active: false,
        ...(kind === 'photo' ? { media_base64: data } : { brochure_base64: data }),
      };
      let id = h.mediaProductId;
      if (id) {
        await api.put(`/products/${id}`, fields);
      } else {
        id = (await api.post('/products', fields)).data.id;
        // Off the Price List: it's only here for its pictures.
        await api.put(`/products/${id}`, { ...fields, media_base64: undefined, brochure_base64: undefined });
      }
      const patch = { mediaProductId: id, ...(kind === 'photo' ? { hasPhoto: true } : { hasDrawing: true }) };
      if (styleKey) styleHeight(styleKey, h.mm, patch);
      else height(h.mm, patch);
      setMsg('Uploaded. Save to keep it with the calculator.');
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Could not upload that');
    } finally { setUploading(''); }
  }

  // ── Gates ────────────────────────────────────────────────────────────────
  const gate = (id, patch) => setSpec(s => ({ ...s, gates: s.gates.map(g => (g.id === id ? { ...g, ...patch } : g)) }));
  const ranges = [...new Set(spec.gates.map(g => g.range).filter(Boolean))];
  const brands = [...new Set(spec.gates.map(g => g.brand).filter(Boolean))];

  // ── The other styles, demolition, bins, painting (Kyle, 27/12/2026) ─────
  const style = (key, patch) => setSpec(s => ({ ...s, styles: { ...s.styles, [key]: { ...s.styles[key], ...patch } } }));
  const styleHeight = (key, mm, patch) => setSpec(s => ({
    ...s,
    styles: { ...s.styles, [key]: { ...s.styles[key], heights: s.styles[key].heights.map(h => (h.mm === mm ? { ...h, ...patch } : h)) } },
  }));
  const [newHeight, setNewHeight] = useState({});
  const section = (key, patch) => setSpec(s => ({ ...s, [key]: { ...s[key], ...patch } }));
  const bin = (id, patch) => setSpec(s => ({ ...s, disposal: { ...s.disposal, bins: s.disposal.bins.map(b => (b.id === id ? { ...b, ...patch } : b)) } }));

  async function save() {
    setSaving(true); setError(''); setMsg('');
    try {
      await api.put('/settings/paling-fence', spec);
      setMsg('Saved. The calculator uses this from the next quote on.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save that');
    } finally { setSaving(false); }
  }

  const num = (value, onChange, suffix) => (
    <span className={styles.numField}>
      <input type="number" min="0" step="1" value={value}
        onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
      {suffix && <em>{suffix}</em>}
    </span>
  );

  // Decimals: dollars and cents, cubic metres.
  const dec = (value, onChange, suffix, step = '0.01') => (
    <span className={styles.numField}>
      <input type="number" min="0" step={step} value={value}
        onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
      {suffix && <em>{suffix}</em>}
    </span>
  );

  return (
    <div className={styles.card}>
      <button type="button" className={styles.head} onClick={() => setOpen(o => !o)}>
        <span>
          <strong>Fence Calculator</strong>
          <em>Timber paling, aluminium, chain link and composite: how we build them, and which Price List item each part is</em>
        </span>
        <span className={styles.chev}>{open ? '▾' : '▸'}</span>
      </button>

      {open && (loading ? (
        <p className={styles.note}>Loading…</p>
      ) : (
        <div className={styles.body}>
          <p className={styles.note}>
            The calculator works out posts, concrete, rails, palings and the cap from a fence
            drawn on the plan. What it reads to do that is all here — nothing about how we
            build is written into the app.
          </p>
          {/* Setting this up does not put the calculator in front of anybody.
              It turns up when a presenter product is pointed at it, and
              nothing else on this page says so. */}
          <p className={styles.where}>
            <strong>To put it in front of a customer:</strong> add or edit a product in the
            sections below and set its <em>Calculator Type</em> to “Fence calculator (guided)”.
            Opening that product in the Sales Presenter then opens this calculator.
          </p>

          {/* ── The rules ── */}
          <h4 className={styles.sub}>Timber paling: how we build them</h4>
          <div className={styles.rules}>
            <label>
              Posts no more than
              {num(spec.rules.maxSpacingMm, v => rule('maxSpacingMm', v), 'mm apart')}
              <em>A run is divided evenly, so the real spacing is this or less</em>
            </label>
            <label>
              Concreted
              {num(spec.rules.embedmentMm, v => rule('embedmentMm', v), 'mm into the ground')}
              <em>Added to the fence height to work out which post to buy</em>
            </label>
            <label>
              Concrete
              {num(spec.rules.bagsPerPost, v => rule('bagsPerPost', v), 'bags per post')}
            </label>
            <label>
              Palings are
              {num(spec.rules.palingWidthMm, v => rule('palingWidthMm', v), 'mm wide')}
              <em>The calculator asks the gap: butted, 25mm, or overlapped 50mm</em>
            </label>
            <label>
              Nails
              {num(spec.rules.nailsPerPalingPerRail, v => rule('nailsPerPalingPerRail', v), 'per paling per rail')}
            </label>
            <label>
              Post tops cut
              {num(spec.rules.postCutBelowMm, v => rule('postCutBelowMm', v), 'mm below the palings')}
              <em>Standard fence. Under a 100 x 50 cap the posts come up flush</em>
            </label>
            <label>
              Alternating panels
              {num(spec.rules.screwsPerRailEnd, v => rule('screwsPerRailEnd', v), 'skew screws per rail end')}
            </label>
            <label>
              Rails come in
              {num(spec.rules.railLengthMm, v => rule('railLengthMm', v), 'mm lengths')}
            </label>
            <label>
              Caps come in
              {num(spec.rules.capLengthMm, v => rule('capLengthMm', v), 'mm lengths')}
            </label>
          </div>

          {/* ── Per height ── */}
          <h4 className={styles.sub}>Each height</h4>
          <p className={styles.note}>
            The post and the paling are a whole product at a length, so each height has its
            own. A {spec.rules.embedmentMm}mm hole means an 1800 fence wants a post at least{' '}
            {1800 + Number(spec.rules.embedmentMm || 0)}mm long.
          </p>
          <div className={styles.heightHead}>
            <div>Height</div><div>Rails</div><div>Post</div><div>Paling</div>
          </div>
          <p className={styles.note}>
            Each height&rsquo;s install photo is the thumbnail on the quote line. The technical drawing
            is drawn by the calculator from what&rsquo;s picked, so there&rsquo;s none to upload.
          </p>
          {spec.heights.map(h => (
            <div key={h.mm} className={styles.heightRow}>
              <div className={styles.heightName}>
                {h.mm}mm
                <em>post {h.mm + Number(spec.rules.embedmentMm || 0)}mm+</em>
              </div>
              <div>{num(h.rails, v => height(h.mm, { rails: v }))}</div>
              <div>
                <ProductPick value={h.postProductId} products={products}
                  placeholder="Search for the 100 x 100 post…"
                  onChange={id => height(h.mm, { postProductId: id })} />
                <div style={{ marginTop: 6 }}>
                  <ProductPick value={h.altPostProductId} products={products}
                    placeholder="Alternating: the 100 x 75 post…"
                    onChange={id => height(h.mm, { altPostProductId: id })} />
                </div>
              </div>
              <div>
                <ProductPick value={h.palingProductId} products={products}
                  placeholder="Search for the paling…"
                  onChange={id => height(h.mm, { palingProductId: id })} />
              </div>
              <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 13, margin: '2px 0 8px' }}>
                <label style={{ cursor: 'pointer' }}>
                  📷 {uploading === `${h.mm}-photo` ? 'Uploading…' : h.hasPhoto ? 'Install photo ✓ (replace)' : 'Add the install photo'}
                  <input type="file" accept="image/*" hidden onChange={e => upload(h, 'photo', e.target.files?.[0])} />
                </label>
              </div>
            </div>
          ))}

          {/* ── The rest ── */}
          <h4 className={styles.sub}>The same whatever the height</h4>
          <div className={styles.parts}>
            <label>
              Rail
              <ProductPick value={spec.components.rail.productId} products={products}
                placeholder="Search for the rail…" onChange={id => part('rail', id)} />
            </label>
            <label>
              65 x 35 grooved cap
              <ProductPick value={spec.components.cap.productId} products={products}
                placeholder="Search for the grooved cap…" onChange={id => part('cap', id)} />
            </label>
            <label>
              100 x 50 cap
              <ProductPick value={spec.components.capFlat.productId} products={products}
                placeholder="Left empty, the rail is used" onChange={id => part('capFlat', id)} />
            </label>
            <label>
              65mm galv nails
              <ProductPick value={spec.components.nail.productId} products={products}
                placeholder="Search for the nails…" onChange={id => part('nail', id)} />
              {num(spec.components.nail.perPack, v => setSpec(s => ({ ...s, components: { ...s.components, nail: { ...s.components.nail, perPack: v } } })), 'nails in one')}
            </label>
            <label>
              100mm galv skew screws (alternating)
              <ProductPick value={spec.components.screw.productId} products={products}
                placeholder="Search for the screws…" onChange={id => part('screw', id)} />
              {num(spec.components.screw.perPack, v => setSpec(s => ({ ...s, components: { ...s.components, screw: { ...s.components.screw, perPack: v } } })), 'screws in one')}
            </label>
            <label>
              Concrete
              <ProductPick value={spec.components.concrete.productId} products={products}
                placeholder="Search for the concrete…" onChange={id => part('concrete', id)} />
            </label>
          </div>

          <h4 className={styles.sub}>Putting it up</h4>
          <div className={styles.rules}>
            <label>
              Install
              {num(spec.labour.perMetre,
                v => setSpec(s => ({ ...s, labour: { ...s.labour, perMetre: v } })), '$ per metre')}
            </label>
            <label>
              And
              {num(spec.labour.perPost,
                v => setSpec(s => ({ ...s, labour: { ...s.labour, perPost: v } })), '$ per post')}
              <em>Digging and concreting is charged by the post, not by the metre</em>
            </label>
            {/* What it costs us, which is a different number from what we
                charge and the only thing that makes a margin real. Left
                empty, a proposal counts labour at cost — no margin on it
                rather than all of it. */}
            <label>
              Costs us
              {num(spec.labour.costPerMetre,
                v => setSpec(s => ({ ...s, labour: { ...s.labour, costPerMetre: v } })), '$ per metre')}
              <em>Left empty, a proposal shows no margin on labour rather than inventing some</em>
            </label>
            <label>
              And
              {num(spec.labour.costPerPost,
                v => setSpec(s => ({ ...s, labour: { ...s.labour, costPerPost: v } })), '$ per post')}
            </label>
          </div>

          {/* ── Gates (Kyle, 26/12/2026) ── */}
          <h4 className={styles.sub}>Gates</h4>
          <p className={styles.note}>
            The gates that can hang in a gateway, picked range › brand › model in the calculator.
            Each has its own kit here, not on the Price List: the gate and the hardware it takes,
            and the hours to hang it. Each gate goes on the quote as its own line, with the
            picture of its dearest part and every part&rsquo;s brochure.
          </p>
          <datalist id="gate-ranges">{ranges.map(r => <option key={r} value={r} />)}</datalist>
          <datalist id="gate-brands">{brands.map(b => <option key={b} value={b} />)}</datalist>
          {spec.gates.map(g => (
            <div key={g.id} style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: 12, marginBottom: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
                <label style={{ fontSize: 12 }}>Range
                  <input list="gate-ranges" value={g.range} placeholder="Timber paling, Aluminium…"
                    onChange={e => gate(g.id, { range: e.target.value })} style={{ width: '100%' }} />
                </label>
                <label style={{ fontSize: 12 }}>Brand
                  <input list="gate-brands" value={g.brand} placeholder="e.g. the supplier"
                    onChange={e => gate(g.id, { brand: e.target.value })} style={{ width: '100%' }} />
                </label>
                <label style={{ fontSize: 12 }}>Model
                  <input value={g.model} placeholder="e.g. Single pedestrian gate"
                    onChange={e => gate(g.id, { model: e.target.value })} style={{ width: '100%' }} />
                </label>
                <label style={{ fontSize: 12 }}>For a fence
                  <select value={g.heightMm || ''} onChange={e => gate(g.id, { heightMm: e.target.value ? Number(e.target.value) : null })} style={{ width: '100%' }}>
                    <option value="">Any height</option>
                    {spec.heights.map(h => <option key={h.mm} value={h.mm}>{h.mm}mm high</option>)}
                  </select>
                </label>
                <label style={{ fontSize: 12 }}>Width
                  {num(g.widthMm || '', v => gate(g.id, { widthMm: v || null }), 'mm')}
                </label>
                <label style={{ fontSize: 12 }}>Hours to hang
                  <input type="number" min="0" step="0.25" value={g.labourHours || ''}
                    onChange={e => gate(g.id, { labourHours: Number(e.target.value) || 0 })} style={{ width: '100%' }} />
                </label>
              </div>
              <div style={{ marginTop: 8, fontSize: 12, fontWeight: 600 }}>Its kit</div>
              {g.parts.map((part, i) => (
                <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                  <div style={{ flex: 1 }}>
                    <ProductPick value={part.productId} products={products} placeholder="Search for the part…"
                      onChange={id => gate(g.id, { parts: g.parts.map((x, j) => (j === i ? { ...x, productId: id } : x)) })} />
                  </div>
                  <input type="number" min="0" step="1" value={part.qty} aria-label="How many"
                    onChange={e => gate(g.id, { parts: g.parts.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value) || 0 } : x)) })}
                    style={{ width: 64 }} />
                  <button type="button" className={styles.reset} aria-label="Remove this part"
                    onClick={() => gate(g.id, { parts: g.parts.filter((_, j) => j !== i) })}>✕</button>
                </div>
              ))}
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <button type="button" className={styles.reset}
                  onClick={() => gate(g.id, { parts: [...g.parts, { productId: null, qty: 1 }] })}>+ A part</button>
                <button type="button" className={styles.reset} style={{ marginLeft: 'auto', color: '#b91c1c' }}
                  onClick={() => setSpec(s => ({ ...s, gates: s.gates.filter(x => x.id !== g.id) }))}>Remove this gate</button>
              </div>
            </div>
          ))}
          <button type="button" className={styles.reset}
            onClick={() => setSpec(s => ({ ...s, gates: [...s.gates, newGate()] }))}>+ Add a gate model</button>
          <div className={styles.rules} style={{ marginTop: 10 }}>
            <label>
              Hanging a gate
              {num(spec.gateLabour.perHour,
                v => setSpec(s => ({ ...s, gateLabour: { ...s.gateLabour, perHour: v } })), '$ per hour')}
            </label>
            <label>
              Costs us
              {num(spec.gateLabour.costPerHour,
                v => setSpec(s => ({ ...s, gateLabour: { ...s.gateLabour, costPerHour: v } })), '$ per hour')}
              <em>Left empty, a gate shows no margin on labour rather than inventing some</em>
            </label>
          </div>

          {/* ── The other styles ── */}
          <h4 className={styles.sub}>Aluminium, chain link and composite</h4>
          <p className={styles.note}>
            Counted the way the Urban Group calculator counts them: posts at no more than the bay
            width apart, one at each end, corner and gateway. Each part is so many of a Price List
            product per bay, per post, per metre of fence or per gateway, for every height or just
            one. Until a part is picked, the calculator says so rather than pricing it at nothing.
          </p>
          <p className={styles.note}>
            Every Urban Group model on the Price List is also offered under each of these styles, in a
            Model dropdown. A model brings its own panel sizes, posts and prices from the Price List, so
            nothing needs setting up here for it; the parts below are for a fence that isn&rsquo;t an Urban
            Group model, and the labour rates apply either way.
          </p>
          {STYLE_KEYS.map(k => {
            const st = spec.styles[k];
            return (
              <div key={k} style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: 12, marginBottom: 12 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
                  <label style={{ fontSize: 12 }}>Name in the calculator
                    <input value={st.label} onChange={e => style(k, { label: e.target.value })} style={{ width: '100%' }} />
                  </label>
                  <label style={{ fontSize: 12 }}>Under the name
                    <input value={st.sub} onChange={e => style(k, { sub: e.target.value })} style={{ width: '100%' }} />
                  </label>
                  <label style={{ fontSize: 12 }}>Posts no more than
                    {num(st.bayWidthMm, v => style(k, { bayWidthMm: v }), 'mm apart')}
                  </label>
                </div>
                <div style={{ marginTop: 10, fontSize: 12, fontWeight: 600 }}>Heights</div>
                {st.heights.map(h => (
                  <div key={h.mm} style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, marginTop: 4 }}>
                    <strong style={{ width: 70 }}>{h.mm}mm</strong>
                    <label style={{ cursor: 'pointer' }}>
                      📷 {uploading === `${k}${h.mm}-photo` ? 'Uploading…' : h.hasPhoto ? 'Install photo ✓' : 'Install photo'}
                      <input type="file" accept="image/*" hidden onChange={e => upload(h, 'photo', e.target.files?.[0], k)} />
                    </label>
                    {st.heights.length > 1 && (
                      <button type="button" className={styles.reset} aria-label={`Remove ${h.mm}mm`}
                        onClick={() => style(k, { heights: st.heights.filter(x => x.mm !== h.mm) })}>✕</button>
                    )}
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                  {num(newHeight[k] || '', v => setNewHeight(n => ({ ...n, [k]: v })), 'mm')}
                  <button type="button" className={styles.reset}
                    disabled={!(Number(newHeight[k]) > 0) || st.heights.some(h => h.mm === Number(newHeight[k]))}
                    onClick={() => {
                      style(k, { heights: [...st.heights, { mm: Number(newHeight[k]), mediaProductId: null }].sort((a, b) => a.mm - b.mm) });
                      setNewHeight(n => ({ ...n, [k]: '' }));
                    }}>+ A height</button>
                </div>
                <div style={{ marginTop: 10, fontSize: 12, fontWeight: 600 }}>Its parts</div>
                {st.parts.map((pt, i) => {
                  const setPart = patch => style(k, { parts: st.parts.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                  return (
                    <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
                      <div style={{ flex: '1 1 220px' }}>
                        <ProductPick value={pt.productId} products={products} placeholder="Search for the part…"
                          onChange={id => setPart({ productId: id })} />
                      </div>
                      <input type="number" min="0" step="0.1" value={pt.qty} aria-label="How many"
                        onChange={e => setPart({ qty: Number(e.target.value) || 0 })} style={{ width: 64 }} />
                      <select value={pt.per} aria-label="Per" onChange={e => setPart({ per: e.target.value })}>
                        <option value="bay">per bay</option>
                        <option value="post">per post</option>
                        <option value="metre">per metre</option>
                        <option value="gateway">per gateway</option>
                      </select>
                      <select value={pt.heightMm || ''} aria-label="Height" onChange={e => setPart({ heightMm: e.target.value ? Number(e.target.value) : null })}>
                        <option value="">every height</option>
                        {st.heights.map(h => <option key={h.mm} value={h.mm}>{h.mm}mm only</option>)}
                      </select>
                      <button type="button" className={styles.reset} aria-label="Remove this part"
                        onClick={() => style(k, { parts: st.parts.filter((_, j) => j !== i) })}>✕</button>
                    </div>
                  );
                })}
                <button type="button" className={styles.reset} style={{ marginTop: 8 }}
                  onClick={() => style(k, { parts: [...st.parts, { productId: null, qty: 1, per: 'bay', heightMm: null }] })}>+ A part</button>
                <div className={styles.rules} style={{ marginTop: 10 }}>
                  <label>Install
                    {dec(st.labour.perMetre, v => style(k, { labour: { ...st.labour, perMetre: v } }), '$ per metre')}
                  </label>
                  <label>And
                    {dec(st.labour.perPost, v => style(k, { labour: { ...st.labour, perPost: v } }), '$ per post')}
                  </label>
                  <label>Costs us
                    {dec(st.labour.costPerMetre, v => style(k, { labour: { ...st.labour, costPerMetre: v } }), '$ per metre')}
                  </label>
                  <label>And
                    {dec(st.labour.costPerPost, v => style(k, { labour: { ...st.labour, costPerPost: v } }), '$ per post')}
                  </label>
                </div>
              </div>
            );
          })}

          {/* ── Demolition, disposal, painting ── */}
          <h4 className={styles.sub}>Taking an old fence out</h4>
          <p className={styles.note}>Its own line on the quote, by the linear metre. Left at nothing, the calculator leaves it off and says why.</p>
          <div className={styles.rules}>
            <label>Demolish and remove
              {dec(spec.demolition.perMetre, v => section('demolition', { perMetre: v }), '$ per metre')}
            </label>
            <label>Costs us
              {dec(spec.demolition.costPerMetre, v => section('demolition', { costPerMetre: v }), '$ per metre')}
            </label>
          </div>

          <h4 className={styles.sub}>Skip bins</h4>
          <p className={styles.note}>
            The old fence&rsquo;s face in square metres, times the waste it makes, is the bin it needs:
            the smallest that holds it, or as many of the biggest as it takes. A bin with a Price List
            product goes on at that product&rsquo;s price; otherwise at the price here.
          </p>
          <div className={styles.rules}>
            <label>Waste
              {dec(spec.disposal.wastePerM2, v => section('disposal', { wastePerM2: v }), 'm³ per m² of fence')}
              <em>0.1 means 10m² of old fence fills a cubic metre once it&rsquo;s broken up</em>
            </label>
          </div>
          {spec.disposal.bins.map(b => (
            <div key={b.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
              {dec(b.m3, v => bin(b.id, { m3: v }), 'm³', '0.5')}
              {dec(b.price, v => bin(b.id, { price: v }), '$ charge')}
              {dec(b.cost, v => bin(b.id, { cost: v }), '$ costs us')}
              <div style={{ flex: '1 1 200px' }}>
                <ProductPick value={b.productId} products={products} placeholder="Or a Price List product…"
                  onChange={id => bin(b.id, { productId: id })} />
              </div>
              <button type="button" className={styles.reset} aria-label="Remove this bin"
                onClick={() => setSpec(s => ({ ...s, disposal: { ...s.disposal, bins: s.disposal.bins.filter(x => x.id !== b.id) } }))}>✕</button>
            </div>
          ))}
          <button type="button" className={styles.reset} style={{ marginTop: 8 }}
            onClick={() => setSpec(s => ({ ...s, disposal: { ...s.disposal, bins: [...s.disposal.bins, { id: `bin-${Date.now().toString(36)}`, m3: 0, price: 0, cost: 0, productId: null }] } }))}>+ A bin size</button>

          <h4 className={styles.sub}>Painting or staining (timber)</h4>
          <div className={styles.rules}>
            <label>Paint or stain
              {dec(spec.painting.perM2, v => section('painting', { perM2: v }), '$ per m² of fence face')}
              <em>One side or both is asked in the calculator</em>
            </label>
            <label>Costs us
              {dec(spec.painting.costPerM2, v => section('painting', { costPerM2: v }), '$ per m²')}
            </label>
          </div>

          {error && <p className={styles.error}>{error}</p>}
          {msg && <p className={styles.ok}>{msg}</p>}

          <div className={styles.actions}>
            <button type="button" className={styles.reset}
              onClick={() => setSpec(readSpec(DEFAULT_SPEC))}>
              Back to how we normally build them
            </button>
            <button type="button" className={styles.save} disabled={saving} onClick={save}>
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
