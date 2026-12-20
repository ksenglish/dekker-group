import { useState, useEffect, useMemo, useRef } from 'react';
import styles from './ProductPick.module.css';

// Finding a Price List item without scrolling the Price List.
//
// Search as you type, pick, and it collapses to the name and the price so a
// setup panel full of them can be read at a glance. Nothing picked shows the
// search box open, because an empty slot is the thing somebody came to fill.
//
// Every calculator's setup panel needs this, which is why it is here rather
// than copied into each one.
export default function ProductPick({ value, products, onChange, placeholder }) {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const picked = products.find(p => p.id === value) || null;

  useEffect(() => {
    const away = e => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, []);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return products.filter(p => p.name.toLowerCase().includes(q)
      || (p.sku || '').toLowerCase().includes(q)).slice(0, 12);
  }, [search, products]);

  if (picked && !open) {
    return (
      <div className={styles.picked}>
        <span className={styles.pickedName} title={picked.name}>{picked.name}</span>
        <span className={styles.pickedPrice}>
          {picked.unit_price ? `$${(picked.unit_price / 100).toFixed(2)}` : 'no price'}
        </span>
        <button type="button" onClick={() => { setSearch(''); setOpen(true); }}>Change</button>
        <button type="button" onClick={() => onChange(null)}>✕</button>
      </div>
    );
  }

  return (
    <div className={styles.pickBox} ref={box}>
      <input
        value={search}
        autoFocus={open}
        onChange={e => { setSearch(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        placeholder={placeholder}
        autoComplete="off"
      />
      {open && matches.length > 0 && (
        <div className={styles.pickList}>
          {matches.map(p => (
            <button type="button" key={p.id} className={styles.pickOption}
              onMouseDown={() => { onChange(p.id); setOpen(false); setSearch(''); }}>
              <span>{p.name}</span>
              <em>
                {p.unit_price ? `$${(p.unit_price / 100).toFixed(2)}` : 'no price'}
                {p.unit && p.unit !== 'each' ? ` per ${p.unit}` : ''}
              </em>
            </button>
          ))}
        </div>
      )}
      {open && search.trim() && matches.length === 0 && (
        <div className={styles.pickList}>
          <p className={styles.pickNone}>
            Nothing on the Price List matches that. Add it under Price List first, then come
            back and pick it here.
          </p>
        </div>
      )}
    </div>
  );
}
