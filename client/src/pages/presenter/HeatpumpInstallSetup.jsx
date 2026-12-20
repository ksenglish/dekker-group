import { useState, useEffect } from 'react';
import api from '../../lib/api';
import ProductPick from '../../components/calc/ProductPick';
import { readSpec, DEFAULT_SPEC } from './heatpumpInstall';
import styles from './PalingFenceSetup.module.css';

// What goes on a heat pump install, written down where it can be changed.
//
// The calculator works out which unit the room needs and how much pipe the
// run takes; this says what a run of pipe is on the Price List, what else goes
// on the van, and what each mounting option adds. All of it changes — a
// supplier swaps a trunking, somebody standardises on a different isolator —
// and none of that should need anybody to touch the app, which is the whole
// reason this page exists.
//
// The look is the fence setup's, on purpose: two setup panels on the same
// page that look like two different apps is how people stop trusting either.

const PER = {
  install: 'each install',
  pipeMetre: 'per metre of pipe',
  cableMetre: 'per metre of cable',
  trunking: 'per length of trunking',
};

export default function HeatpumpInstallSetup() {
  const [spec, setSpec] = useState(() => readSpec(null));
  const [products, setProducts] = useState([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      api.get('/settings/heatpump-install').then(r => r.data).catch(() => ({})),
      api.get('/products').then(r => r.data).catch(() => []),
    ]).then(([stored, list]) => {
      setSpec(readSpec(stored));
      setProducts(list);
    }).finally(() => setLoading(false));
  }, []);

  const rule = (key, value) => setSpec(s => ({ ...s, rules: { ...s.rules, [key]: value } }));
  const component = (key, patch) => setSpec(s => ({
    ...s,
    components: s.components.map(c => (c.key === key ? { ...c, ...patch } : c)),
  }));
  const mount = (key, patch) => setSpec(s => ({
    ...s,
    mounts: s.mounts.map(m => (m.key === key ? { ...m, ...patch } : m)),
  }));
  const labour = (key, value) => setSpec(s => ({ ...s, labour: { ...s.labour, [key]: value } }));

  async function save() {
    setSaving(true); setError(''); setMsg('');
    try {
      await api.put('/settings/heatpump-install', spec);
      setMsg('Saved. The calculator uses this from the next quote on.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save that');
    } finally { setSaving(false); }
  }

  const num = (value, onChange, suffix) => (
    <span className={styles.numField}>
      <input type="number" min="0" step="0.5" value={value}
        onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
      {suffix && <em>{suffix}</em>}
    </span>
  );

  return (
    <div className={styles.card}>
      <button type="button" className={styles.head} onClick={() => setOpen(o => !o)}>
        <span>
          <strong>Heat Pump Install Calculator</strong>
          <em>What goes on an install, and which Price List item each part is</em>
        </span>
        <span className={styles.chev}>{open ? '▾' : '▸'}</span>
      </button>

      {open && (loading ? (
        <p className={styles.note}>Loading…</p>
      ) : (
        <div className={styles.body}>
          {/* ── The rules ── */}
          <h4 className={styles.sub}>A back-to-back install</h4>
          <p className={styles.note}>
            Straight through the wall, outdoor unit on the other side. It is the shortest run
            there is, and it is what everything below is priced against — a longer run only
            changes the pipe, the cable and the trunking.
          </p>
          <div className={styles.rules}>
            <label>
              Pipe, at least
              {num(spec.rules.minPipeMetres, v => rule('minPipeMetres', v), 'metres')}
              <em>A shorter run is still priced at this, because the coil is bought in a length</em>
            </label>
            <label>
              Cable, at least
              {num(spec.rules.minCableMetres, v => rule('minCableMetres', v), 'metres')}
            </label>
            <label>
              Trunking comes in
              {num(spec.rules.trunkingLengthM, v => rule('trunkingLengthM', v), 'metre lengths')}
            </label>
          </div>

          {/* ── What goes on every one ── */}
          <h4 className={styles.sub}>On every install</h4>
          <p className={styles.note}>
            Some of these are one each however long the run; the rest follow the pipe. A part
            with nothing picked still shows on the take-off, so a total that is light says why.
          </p>
          <div className={styles.heightHead}>
            <div>Part</div><div>How many</div><div>Price List item</div><div />
          </div>
          {spec.components.map(c => (
            <div key={c.key} className={styles.heightRow}>
              <div className={styles.heightName}>
                {c.label}
                <em>{PER[c.per] || 'each install'}</em>
              </div>
              <div>
                {c.per === 'install'
                  ? num(c.qty, v => component(c.key, { qty: v }))
                  : <span className={styles.note}>with the run</span>}
              </div>
              <div>
                <ProductPick value={c.productId} products={products}
                  placeholder={`Search for the ${c.label.toLowerCase()}…`}
                  onChange={id => component(c.key, { productId: id })} />
              </div>
              <div />
            </div>
          ))}

          {/* ── The mount ── */}
          <h4 className={styles.sub}>What the outdoor unit goes on</h4>
          <p className={styles.note}>
            One of these is always chosen on the calculator, and it is the only answer that adds
            anything beyond the kit above. Concrete or pavers usually adds nothing — the slab is
            already there — so leaving it with no product is right, not a gap.
          </p>
          <div className={styles.heightHead}>
            <div>Installed on</div><div>How many</div><div>Price List item</div><div />
          </div>
          {spec.mounts.map(m => (
            <div key={m.key} className={styles.heightRow}>
              <div className={styles.heightName}>
                {m.label}
                <em>{m.sub}</em>
              </div>
              <div>{num(m.qty, v => mount(m.key, { qty: v }))}</div>
              <div>
                <ProductPick value={m.productId} products={products}
                  placeholder={`Search for the ${m.label.toLowerCase()}…`}
                  onChange={id => mount(m.key, { productId: id })} />
              </div>
              <div />
            </div>
          ))}

          {/* ── Labour ── */}
          <h4 className={styles.sub}>Putting it in</h4>
          <div className={styles.rules}>
            <label>
              Install
              {num(spec.labour.perInstall, v => labour('perInstall', v), '$ each')}
              <em>The job itself, back to back</em>
            </label>
            <label>
              And
              {num(spec.labour.perExtraMetre, v => labour('perExtraMetre', v), '$ per extra metre')}
              <em>
                Only the metres past the {spec.rules.minPipeMetres} a back-to-back already includes
              </em>
            </label>
            {/* What it costs us, which is a different number from what we
                charge and the only thing that makes a margin real. Left
                empty, a proposal counts labour at cost — no margin on it
                rather than all of it. */}
            <label>
              Costs us
              {num(spec.labour.costPerInstall, v => labour('costPerInstall', v), '$ each')}
              <em>Left empty, a proposal shows no margin on labour rather than inventing some</em>
            </label>
            <label>
              And
              {num(spec.labour.costPerExtraMetre, v => labour('costPerExtraMetre', v), '$ per extra metre')}
            </label>
          </div>

          {error && <p className={styles.error}>{error}</p>}
          {msg && <p className={styles.ok}>{msg}</p>}

          <div className={styles.actions}>
            <button type="button" className={styles.reset}
              onClick={() => setSpec(readSpec(DEFAULT_SPEC))}>
              Back to the standard kit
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
