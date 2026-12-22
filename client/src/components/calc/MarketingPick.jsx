import { useState, useEffect } from 'react';
import api from '../../lib/api';
import { useAuthedUrl } from '../products/authedFile';
import styles from './MarketingPick.module.css';

// Picking a file out of the Marketing Library, search as you type.
//
// The same shape as ProductPick, deliberately: somebody setting up a
// calculator should not have to learn two pickers. This one reaches the
// Marketing Library instead of the Price List, which is where things that are
// pictures rather than products already live — brand logos among them.

export default function MarketingPick({ value, onChange, placeholder = 'Search the Marketing Library…' }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [chosen, setChosen] = useState(null);
  const [open, setOpen] = useState(false);

  // What is already picked, named rather than left as an id. A file that has
  // since been deleted simply shows as missing, which is the truth.
  useEffect(() => {
    if (!value) { setChosen(null); return; }
    if (chosen?.id === value) return;
    api.get(`/marketing/assets/${value}`)
      .then(r => setChosen(r.data))
      .catch(() => setChosen(null));
  }, [value, chosen]);

  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults([]); return undefined; }
    const t = setTimeout(() => {
      api.get('/marketing/search', { params: { q } })
        .then(r => setResults((r.data || []).filter(a => a.has_thumb).slice(0, 8)))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  function take(asset) {
    setChosen(asset);
    setQuery('');
    setResults([]);
    setOpen(false);
    onChange(asset.id);
  }

  if (value && chosen && !open) {
    return (
      <div className={styles.picked}>
        <Thumb asset={chosen} />
        <span className={styles.pickedName}>{chosen.filename || chosen.name}</span>
        <button type="button" className={styles.change} onClick={() => setOpen(true)}>Change</button>
        <button type="button" className={styles.clear} title="Use the brand's name instead"
          onClick={() => { setChosen(null); onChange(null); }}>×</button>
      </div>
    );
  }

  return (
    <div className={styles.pick}>
      <input type="text" value={query} placeholder={placeholder}
        onChange={e => setQuery(e.target.value)} className={styles.input} />
      {results.length > 0 && (
        <ul className={styles.results}>
          {results.map(a => (
            <li key={a.id}>
              <button type="button" onClick={() => take(a)} className={styles.result}>
                <Thumb asset={a} />
                <span className={styles.resultName}>{a.filename || a.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {value && open && (
        <button type="button" className={styles.cancel} onClick={() => setOpen(false)}>
          Keep the one already picked
        </button>
      )}
    </div>
  );
}

function Thumb({ asset }) {
  const { url, failed } = useAuthedUrl(asset?.has_thumb ? `/marketing/assets/${asset.id}/thumb` : null);
  if (!url || failed) return <span className={styles.thumbBlank} />;
  return <img src={url} alt="" className={styles.thumb} />;
}
