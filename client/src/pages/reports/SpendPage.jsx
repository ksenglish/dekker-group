import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import api from '../../lib/api';
import { toLocalDateStr } from '../../lib/date';
import styles from './Reports.module.css';
import own from './Spend.module.css';

// What was spent on a category of used-up supplier invoice lines, by month.
//
// A line on a supplier invoice that is not stock and not a job is "used up",
// and can say what on: Consumables, Expenses › Vehicle, Expenses › Office.
// This is the page that adds those up — what the vans cost this financial
// year, month by month — and where the categories themselves are kept.
//
// Anything finer than a category ("tyres") is a question for the Assistant,
// which searches the lines themselves.

const money = n => '$' + (Number(n) || 0).toLocaleString('en-NZ',
  { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = ym => { const [y, m] = ym.split('-'); return `${MONTHS[Number(m) - 1]} ${y}`; };

// New Zealand's financial year starts on 1 April.
function presets() {
  const now = new Date();
  const iso = d => toLocalDateStr(d);
  const fyStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const back = new Date(now); back.setMonth(back.getMonth() - 11); back.setDate(1);
  return [
    { label: 'This financial year', from: `${fyStartYear}-04-01`, to: `${fyStartYear + 1}-03-31` },
    { label: 'Last financial year', from: `${fyStartYear - 1}-04-01`, to: `${fyStartYear}-03-31` },
    { label: 'This calendar year', from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31` },
    { label: 'Last 12 months', from: iso(back), to: iso(now) },
  ];
}

export default function SpendPage() {
  const PRESETS = presets();
  const [from, setFrom] = useState(PRESETS[0].from);
  const [to, setTo] = useState(PRESETS[0].to);
  const [categoryId, setCategoryId] = useState('');
  const [cats, setCats] = useState([]);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [managing, setManaging] = useState(false);

  const loadCats = useCallback(() => {
    api.get('/spend/categories', { params: { all: '1' } })
      .then(r => setCats(r.data))
      .catch(() => setError('Could not load the categories'));
  }, []);
  useEffect(() => { loadCats(); }, [loadCats]);

  useEffect(() => {
    if (!from || !to) return;
    let gone = false;
    setLoading(true); setError('');
    api.get('/spend/report', { params: { from, to, category_id: categoryId || undefined } })
      .then(r => { if (!gone) setReport(r.data); })
      .catch(err => { if (!gone) setError(err.response?.data?.error || 'Could not add that up'); })
      .finally(() => { if (!gone) setLoading(false); });
    return () => { gone = true; };
  }, [from, to, categoryId]);

  const visible = cats.filter(c => c.is_active);
  const peak = Math.max(1, ...(report?.by_month || []).map(m => Math.abs(m.total)));

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>Spend by category</div>
          <div className={styles.pageSubtitle}>
            Supplier invoice lines marked as used up, by what they were spent on. Excludes GST.
          </div>
        </div>
        <Link to="/reports" className={styles.backLink}>← Reports</Link>
      </div>

      <div className={own.controls}>
        <select className={styles.dateInput} value={categoryId} onChange={e => setCategoryId(e.target.value)}>
          <option value="">All categories</option>
          {visible.map(c => <option key={c.id} value={c.id}>{c.path}</option>)}
        </select>
        <div className={styles.dateRange}>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)} className={styles.dateInput} />
          <span>to</span>
          <input type="date" value={to} onChange={e => setTo(e.target.value)} className={styles.dateInput} />
        </div>
      </div>
      <div className={styles.periodToggle} style={{ marginBottom: 18 }}>
        {PRESETS.map(p => (
          <button key={p.label} onClick={() => { setFrom(p.from); setTo(p.to); }}
            className={from === p.from && to === p.to ? styles.periodBtnActive : styles.periodBtn}>
            {p.label}
          </button>
        ))}
      </div>

      {error && <div className={styles.emptySmall} style={{ color: 'var(--color-error)' }}>{error}</div>}
      {loading && !report && <div className={styles.emptySmall}>Adding it up…</div>}

      {report && (
        <>
          <div className={styles.statsRow}>
            <div className={styles.statCard}>
              <div className={styles.statValue}>{money(report.total)}</div>
              <div className={styles.statLabel}>
                {report.category?.path || 'All categories'} · {report.line_count} line{report.line_count === 1 ? '' : 's'}
              </div>
            </div>
          </div>

          <div className={styles.card}>
            <div className={styles.cardHeader}><h2>By month</h2></div>
            <div className={own.table}>
              {report.by_month.map(m => (
                <div key={m.month} className={own.row}>
                  <span>{monthLabel(m.month)}</span>
                  <span className={own.bar}>
                    <span style={{ width: `${(Math.abs(m.total) / peak) * 100}%` }} />
                  </span>
                  <span className={own.amount}>{money(m.total)}</span>
                </div>
              ))}
              <div className={`${own.row} ${own.total}`}>
                <span>Total</span><span /><span className={own.amount}>{money(report.total)}</span>
              </div>
            </div>
          </div>

          <div className={own.twoCol}>
            <div className={styles.card}>
              <div className={styles.cardHeader}>
                <h2>{report.category ? 'By sub-category' : 'By category'}</h2>
              </div>
              <div className={own.table}>
                {report.by_category.length === 0 && <div className={styles.emptySmall}>Nothing in this range.</div>}
                {report.by_category.map(g => (
                  <div key={g.id || 'none'} className={own.row2}>
                    <span>{g.label}</span><span className={own.amount}>{money(g.total)}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardHeader}><h2>By supplier</h2></div>
              <div className={own.table}>
                {report.by_supplier.length === 0 && <div className={styles.emptySmall}>Nothing in this range.</div>}
                {report.by_supplier.map(s => (
                  <div key={s.supplier} className={own.row2}>
                    <span>{s.supplier}</span><span className={own.amount}>{money(s.total)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      <div className={styles.card}>
        <div className={styles.cardHeader} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2>Categories</h2>
          <button className={styles.btnSmall} onClick={() => setManaging(m => !m)}>
            {managing ? 'Done' : 'Manage'}
          </button>
        </div>
        {managing && <ManageCategories cats={cats} onChanged={loadCats} />}
      </div>
    </div>
  );
}

// Add, rename, hide. No delete: lines already filed under a category keep it.
function ManageCategories({ cats, onChanged }) {
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [error, setError] = useState('');
  const tops = cats.filter(c => !c.parent_id);

  const act = async fn => {
    setError('');
    try { await fn(); onChanged(); }
    catch (err) { setError(err.response?.data?.error || 'That did not work'); }
  };

  return (
    <div className={own.manage}>
      {error && <div style={{ color: 'var(--color-error)', marginBottom: 8 }}>{error}</div>}
      {cats.map(c => (
        <div key={c.id} className={own.row2} style={{ opacity: c.is_active ? 1 : 0.5 }}>
          <span style={{ paddingLeft: c.parent_id ? 18 : 0 }}>{c.parent_id ? c.name : <strong>{c.name}</strong>}</span>
          <span className={own.actions}>
            <button className={styles.btnSmall} onClick={() => {
              const next = window.prompt('Rename category', c.name);
              if (next && next.trim() && next !== c.name) act(() => api.put(`/spend/categories/${c.id}`, { name: next }));
            }}>Rename</button>
            <button className={styles.btnSmall}
              onClick={() => act(() => api.put(`/spend/categories/${c.id}`, { is_active: !c.is_active }))}>
              {c.is_active ? 'Hide' : 'Show'}
            </button>
          </span>
        </div>
      ))}
      <form className={own.add} onSubmit={e => {
        e.preventDefault();
        if (!name.trim()) return;
        act(async () => {
          await api.post('/spend/categories', { name, parent_id: parentId || null });
          setName('');
        });
      }}>
        <input className={styles.dateInput} value={name} onChange={e => setName(e.target.value)}
          placeholder="New category, e.g. Insurance" />
        <select className={styles.dateInput} value={parentId} onChange={e => setParentId(e.target.value)}>
          <option value="">At the top level</option>
          {tops.map(c => <option key={c.id} value={c.id}>Under {c.name}</option>)}
        </select>
        <button className={styles.btnSmall} type="submit">Add</button>
      </form>
    </div>
  );
}
