import { useState, useEffect } from 'react';
import api from '../../lib/api';
import { readSpec, DEFAULT_SPEC, newGate } from './palingFence';
import ProductPick from '../../components/calc/ProductPick';
import styles from './PalingFenceSetup.module.css';

// How we build a paling fence, written down where it can be changed.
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
  async function upload(h, kind, file) {
    if (!file) return;
    setUploading(`${h.mm}-${kind}`); setError('');
    try {
      const data = await readFile(file);
      const fields = {
        name: `Paling fence ${(h.mm / 1000).toFixed(1)}m: calculator pictures`,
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
      height(h.mm, { mediaProductId: id, ...(kind === 'photo' ? { hasPhoto: true } : { hasDrawing: true }) });
      setMsg('Uploaded. Save to keep it with the calculator.');
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Could not upload that');
    } finally { setUploading(''); }
  }

  // ── Gates ────────────────────────────────────────────────────────────────
  const gate = (id, patch) => setSpec(s => ({ ...s, gates: s.gates.map(g => (g.id === id ? { ...g, ...patch } : g)) }));
  const ranges = [...new Set(spec.gates.map(g => g.range).filter(Boolean))];
  const brands = [...new Set(spec.gates.map(g => g.brand).filter(Boolean))];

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

  return (
    <div className={styles.card}>
      <button type="button" className={styles.head} onClick={() => setOpen(o => !o)}>
        <span>
          <strong>Timber Paling Fence Calculator</strong>
          <em>How we build them, and which Price List item each part is</em>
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
            sections below and set its <em>Calculator Type</em> to “Timber Paling Fence (drawn
            take-off)”. Opening that product in the Sales Presenter then opens this calculator.
          </p>

          {/* ── The rules ── */}
          <h4 className={styles.sub}>How we build them</h4>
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
              Each paling covers
              {num(spec.rules.palingCoverMm, v => rule('palingCoverMm', v), 'mm')}
              <em>150 is butted up; less overlaps them, more leaves a gap</em>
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
            Each height&rsquo;s pictures: a real install photo is the thumbnail on the quote line, and
            the technical drawing goes with it as its brochure.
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
                  placeholder="Search for the post…"
                  onChange={id => height(h.mm, { postProductId: id })} />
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
                <label style={{ cursor: 'pointer' }}>
                  📐 {uploading === `${h.mm}-drawing` ? 'Uploading…' : h.hasDrawing ? 'Technical drawing ✓ (replace)' : 'Add the technical drawing'}
                  <input type="file" accept="application/pdf,image/*" hidden onChange={e => upload(h, 'drawing', e.target.files?.[0])} />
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
              Top cap
              <ProductPick value={spec.components.cap.productId} products={products}
                placeholder="Search for the cap…" onChange={id => part('cap', id)} />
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
