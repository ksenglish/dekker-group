import { useState, useEffect } from 'react';
import api from '../../lib/api';
import ProductPick from '../../components/calc/ProductPick';
import MarketingPick from '../../components/calc/MarketingPick';
import { brandList } from './heatpumpSizing';
import { readSpec, DEFAULT_SPEC } from './heatpumpInstall';
import HeatpumpSystemsSetup from './HeatpumpSystemsSetup';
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
  const mountPart = (mountKey, partKey, patch) => setSpec(s => ({
    ...s,
    mounts: s.mounts.map(m => (m.key === mountKey ? {
      ...m,
      parts: m.parts.map(pt => (pt.key === partKey ? { ...pt, ...patch } : pt)),
    } : m)),
  }));
  const pipe = (key, patch) => setSpec(s => ({
    ...s,
    pipeSizes: s.pipeSizes.map(x => (x.key === key ? { ...x, ...patch } : x)),
  }));
  const logo = (brand, assetId) => setSpec(s => ({
    ...s,
    brandLogos: { ...s.brandLogos, [brand]: assetId || undefined },
  }));
  const isolator = (key, patch) => setSpec(s => ({
    ...s,
    isolators: s.isolators.map(x => (x.key === key ? { ...x, ...patch } : x)),
  }));
  const extra = (key, patch) => setSpec(s => ({
    ...s,
    extras: { ...s.extras, [key]: { ...s.extras[key], ...patch } },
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
            <label>
              Trunking runs the pipe less
              {num(spec.rules.trunkingLessThanPipeM,
                v => rule('trunkingLessThanPipeM', v), 'metres')}
              <em>
                The last stretch goes through the wall and into the unit with no trunking on
                it, so a 3 metre back-to-back is 2 metres of trunking — one 2m length
              </em>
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

          {/* ── Brand logos ── */}
          <h4 className={styles.sub}>Brand logos</h4>
          <p className={styles.note}>
            What the customer sees on the screen where they pick a brand. These come out of the
            Marketing Library, so upload the logo there once and it is here. A brand with none
            picked shows its own name set large, which still reads — it is just not the logo.
          </p>
          <div className={styles.heightHead}>
            <div>Brand</div><div /><div>Marketing Library file</div><div />
          </div>
          {brandList().map(b => (
            <div key={b} className={styles.heightRow}>
              <div className={styles.heightName}>{b}</div>
              <div />
              <div>
                <MarketingPick value={spec.brandLogos?.[b] || null}
                  placeholder={`Search for the ${b} logo…`}
                  onChange={id => logo(b, id)} />
              </div>
              <div />
            </div>
          ))}

          {/* ── Pair coil by size ── */}
          <h4 className={styles.sub}>Pair coil, by the size the unit takes</h4>
          <p className={styles.note}>
            A 2.5kW unit takes ¼ – ⅜ and a 9kW takes ⅜ – ⅝. Which size a model needs comes off
            its own technical table and is already recorded against it; which coil that is on
            the Price List is this. A model with nothing recorded falls back to the standard
            pair coil above, so a gap here costs detail, not a quote.
          </p>
          <p className={styles.note}>
            These are sold on a roll, so the Price List price is the roll's. Say how long the
            roll is and an install carries the metres it uses out of it — a 3 metre back-to-back
            off a 20 metre roll is 3/20 of one, not three of them, and the other 17 metres is
            still on the van and still ours to sell. Set the roll to 0 where the product really
            is priced by the metre.
          </p>
          <div className={styles.heightHead}>
            <div>Size</div><div>Roll is</div><div>Price List item</div><div />
          </div>
          {spec.pipeSizes.map(ps => (
            <div key={ps.key} className={styles.heightRow}>
              <div className={styles.heightName}>
                {ps.label}
                <em>{ps.liquidMm} / {ps.gasMm}mm</em>
              </div>
              <div>{num(ps.rollMetres, v => pipe(ps.key, { rollMetres: v }), 'metres')}</div>
              <div>
                <ProductPick value={ps.productId} products={products}
                  placeholder={`Search for the ${ps.label} coil…`}
                  onChange={id => pipe(ps.key, { productId: id })} />
              </div>
              <div />
            </div>
          ))}

          {/* ── Isolators by rating ── */}
          <h4 className={styles.sub}>Isolator, by what the unit draws</h4>
          <p className={styles.note}>
            The smallest one that covers the unit is the one quoted — an install does not get a
            32A switch because the list happens to run that far. A unit drawing more than
            anything here falls back to the standard isolator and says so on the quote.
          </p>
          <div className={styles.heightHead}>
            <div>Covers</div><div>Up to</div><div>Price List item</div><div />
          </div>
          {spec.isolators.map(iso => (
            <div key={iso.key} className={styles.heightRow}>
              <div className={styles.heightName}>{iso.label}</div>
              <div>{num(iso.maxAmps, v => isolator(iso.key, { maxAmps: v }), 'amps')}</div>
              <div>
                <ProductPick value={iso.productId} products={products}
                  placeholder={`Search for the ${iso.maxAmps}A isolator…`}
                  onChange={id => isolator(iso.key, { productId: id })} />
              </div>
              <div />
            </div>
          ))}

          {/* ── The mount ── */}
          <h4 className={styles.sub}>What the outdoor unit goes on</h4>
          <p className={styles.note}>
            One of these is always chosen on the calculator, and it is the only answer that adds
            anything beyond the kit above. Each carries whatever it takes — a polyslab is the
            slab and the feet that stand on it. The feet live here rather than in the kit
            because a unit on a wall or roof bracket bolts to the bracket and never stands on
            them; in the kit, every bracket install was quoting a set nobody fits.
          </p>
          <div className={styles.heightHead}>
            <div>Installed on</div><div>How many</div><div>Price List item</div><div />
          </div>
          {spec.mounts.map(m => m.parts.map((pt, i) => (
            <div key={`${m.key}-${pt.key}`} className={styles.heightRow}>
              <div className={styles.heightName}>
                {i === 0 ? m.label : ''}
                <em>{i === 0 ? m.sub : `…and the ${pt.label.toLowerCase()}`}</em>
              </div>
              <div>{num(pt.qty, v => mountPart(m.key, pt.key, { qty: v }))}</div>
              <div>
                <ProductPick value={pt.productId} products={products}
                  placeholder={`Search for the ${pt.label.toLowerCase()}…`}
                  onChange={id => mountPart(m.key, pt.key, { productId: id })} />
              </div>
              <div />
            </div>
          )))}

          {/* ── The two things the calculator asks about ── */}
          <h4 className={styles.sub}>Asked about on the way through</h4>
          <p className={styles.note}>
            Neither is on a standard install. The calculator asks, and each goes on only when
            the answer says so. With nothing picked the question is still asked and nothing is
            added, which is a quote that is light rather than wrong.
          </p>
          <div className={styles.heightHead}>
            <div>Part</div><div>How many</div><div>Price List item</div><div />
          </div>
          <div className={styles.heightRow}>
            <div className={styles.heightName}>
              Condensate pump
              <em>Where the drain cannot fall away on its own</em>
            </div>
            <div>{num(spec.extras.condensatePump.qty, v => extra('condensatePump', { qty: v }))}</div>
            <div>
              <ProductPick value={spec.extras.condensatePump.productId} products={products}
                placeholder="Search for the condensate pump…"
                onChange={id => extra('condensatePump', { productId: id })} />
            </div>
            <div />
          </div>
          <div className={styles.heightRow}>
            <div className={styles.heightName}>
              Trunking corner bend
              <em>One per turn the trunking makes, counted on the calculator</em>
            </div>
            <div className={styles.note}>per bend</div>
            <div>
              <ProductPick value={spec.extras.cornerBend.productId} products={products}
                placeholder="Search for the corner bend…"
                onChange={id => extra('cornerBend', { productId: id })} />
            </div>
            <div />
          </div>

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

          {/* ── Whole-home ducted and multi-split (Kyle, 2/1/2027) ── */}
          <HeatpumpSystemsSetup systems={spec.systems} products={products}
            onChange={systems => setSpec(sp => ({ ...sp, systems }))} />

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
