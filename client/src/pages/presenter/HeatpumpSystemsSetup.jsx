import ProductPick from '../../components/calc/ProductPick';
import { readSystems, unitsFor, SYSTEM_DEFAULTS } from './heatpumpSystems';
import styles from './PalingFenceSetup.module.css';

// Presenter Setup › Heat Pump Install Calculator › Ducted and multi-split
// (Kyle, 2/1/2027). Every default in heatpumpSystems.js can be changed here.
// The unit lists can be left empty: the calculator then finds the units on
// the Price List by name, and says here which it found.

const UNIT_LISTS = [
  { kind: 'ducted', label: 'Ducted units', path: ['ducted', 'units'], word: 'ducted' },
  { kind: 'outdoor', label: 'Multi-split outdoor units', path: ['multi', 'outdoors'], word: '"multi" and "outdoor"', ports: true },
  { kind: 'head', label: 'Multi-split indoor units', path: ['multi', 'heads'], word: '"multi" and "indoor" or "wall"' },
];

export default function HeatpumpSystemsSetup({ systems, products, onChange }) {
  const raw = systems && typeof systems === 'object' ? systems : {};
  const s = readSystems(raw);
  const set = (path, value) => {
    const next = { ...raw };
    if (path.length === 1) next[path[0]] = value;
    else next[path[0]] = { ...(raw[path[0]] || {}), [path[1]]: value };
    onChange(next);
  };
  const num = (path, value, suffix, step = 0.5) => (
    <span className={styles.numField}>
      <input type="number" min="0" step={step} value={value ?? ''} aria-label={path.join(' ')}
        onChange={e => set(path, e.target.value === '' ? '' : Number(e.target.value))} />
      {suffix && <em>{suffix}</em>}
    </span>
  );
  const pick = (path, label) => (
    <div className={styles.heightRow}>
      <div className={styles.heightName}>{label}</div>
      <div />
      <div><ProductPick value={raw[path[0]]?.[path[1]] || null} products={products} placeholder={`Search for the ${label.toLowerCase()}…`} onChange={id => set(path, id)} /></div>
      <div />
    </div>
  );

  return (
    <>
      <h4 className={styles.sub}>Ducted and multi-split</h4>
      <p className={styles.note}>
        Sized the same way as a room (floor area × ceiling height × insulation): over the whole heated
        area for a ducted system, and room by room for a multi-split, where the outdoor unit has to cover
        every room together and take that many indoor units.
      </p>

      {UNIT_LISTS.map(list => {
        const saved = Array.isArray(raw[list.path[0]]?.[list.path[1]]) ? raw[list.path[0]][list.path[1]] : [];
        const found = saved.length ? [] : unitsFor(list.kind, raw, products);
        const write = rows => set(list.path, rows);
        return (
          <div key={list.kind} style={{ marginBottom: 14 }} data-testid={`units-${list.kind}`}>
            <div className={styles.heightHead}>
              <div>{list.label}</div><div>Heating kW{list.ports ? ' · indoor units' : ''}</div><div>Price List item</div><div />
            </div>
            {saved.map((u, i) => (
              <div key={i} className={styles.heightRow}>
                <div className={styles.heightName}>{products.find(p => p.id === u.productId)?.name || 'Pick the unit'}</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input type="number" min="0" step="0.1" value={u.heatKw ?? ''} aria-label={`${list.label} ${i + 1} kW`} style={{ width: 70 }}
                    onChange={e => write(saved.map((x, j) => (j === i ? { ...x, heatKw: e.target.value === '' ? null : Number(e.target.value) } : x)))} />
                  {list.ports && (
                    <input type="number" min="1" step="1" value={u.maxHeads ?? ''} aria-label={`${list.label} ${i + 1} indoor units`} style={{ width: 56 }}
                      onChange={e => write(saved.map((x, j) => (j === i ? { ...x, maxHeads: e.target.value === '' ? null : Number(e.target.value) } : x)))} />
                  )}
                </div>
                <div><ProductPick value={u.productId} products={products} placeholder="Search the Price List…"
                  onChange={id => write(saved.map((x, j) => (j === i ? { ...x, productId: id } : x)))} /></div>
                <div><button type="button" className={styles.reset} onClick={() => write(saved.filter((_, j) => j !== i))}>Remove</button></div>
              </div>
            ))}
            {!saved.length && (
              <p className={styles.note}>
                None listed, so the calculator finds them on the Price List: products with {list.word} in the name.{' '}
                {found.length
                  ? <>It finds {found.length}: {found.map(u => `${u.product.name} (${u.heatKw}kW${list.ports ? `, ${u.maxHeads} indoor` : ''})`).join('; ')}.</>
                  : <>It finds none yet.</>}
              </p>
            )}
            <button type="button" className={styles.reset}
              onClick={() => write([...(saved.length ? saved : found.map(u => ({ productId: u.productId, heatKw: u.heatKw, ...(list.ports ? { maxHeads: u.maxHeads } : {}) }))), ...(saved.length ? [{ productId: null, heatKw: null }] : [])])}>
              {saved.length ? 'Add a unit' : found.length ? 'List these to edit them' : 'Add a unit'}
            </button>
          </div>
        );
      })}

      <div className={styles.heightHead}><div>Ducted parts</div><div /><div>Price List item</div><div /></div>
      {pick(['ducted', 'outletProductId'], 'Ceiling outlet')}
      {pick(['ducted', 'ductProductId'], 'Flexible duct, by the metre')}
      {pick(['ducted', 'returnProductId'], 'Return air grille')}
      {pick(['ducted', 'controllerProductId'], 'Wall controller')}
      {pick(['ducted', 'zone4ProductId'], 'Zoning kit, up to 4 zones')}
      {pick(['ducted', 'zone10ProductId'], 'Zoning kit, up to 10 zones')}
      <p className={styles.note}>Zoned, the zoning kit takes the wall controller&rsquo;s place. Left unpicked, the kit is found on the Price List by &ldquo;ZoneIQ&rdquo; and 4 or 10 in its name.</p>

      <div className={styles.rules} style={{ marginTop: 12 }}>
        <label>Duct to each outlet{num(['ducted', 'ductPerOutletM'], s.ducted.ductPerOutletM, 'metres')}</label>
        <label>Ducted install{num(['ducted', 'hoursBase'], s.ducted.hoursBase, 'hours')}<em>Plus the hours an outlet below</em></label>
        <label>Each outlet{num(['ducted', 'hoursPerOutlet'], s.ducted.hoursPerOutlet, 'hours')}</label>
        <label>Multi-split outdoor unit{num(['multi', 'hoursOutdoor'], s.multi.hoursOutdoor, 'hours')}</label>
        <label>Each indoor unit{num(['multi', 'hoursPerHead'], s.multi.hoursPerHead, 'hours')}</label>
        <label>Indoor units an outdoor unit takes{num(['multi', 'defaultMaxHeads'], s.multi.defaultMaxHeads, 'where its name doesn\u2019t say', 1)}</label>
        <label>Charge{num(['perHour'], raw.perHour ?? '', '$ an hour')}<em>Left empty, no labour goes on</em></label>
        <label>Costs us{num(['costPerHour'], raw.costPerHour ?? '', '$ an hour')}</label>
      </div>
      <p className={styles.note}>
        Defaults: {SYSTEM_DEFAULTS.ducted.ductPerOutletM}m of duct an outlet, {SYSTEM_DEFAULTS.ducted.hoursBase} hours plus {SYSTEM_DEFAULTS.ducted.hoursPerOutlet} an outlet for ducted,
        {' '}{SYSTEM_DEFAULTS.multi.hoursOutdoor} hours plus {SYSTEM_DEFAULTS.multi.hoursPerHead} an indoor unit for a multi-split. The pipe uses the pair coil sizes above
        (⅜ – ⅝ for ducted; ¼ – ⅜ for an indoor unit up to {SYSTEM_DEFAULTS.multi.smallPipeUpToKw}kW, ¼ – ½ above), the isolator and the mount as a highwall does.
      </p>
    </>
  );
}
