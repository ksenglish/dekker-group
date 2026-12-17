import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { isSuperAdmin } from '../../lib/permissions';
import styles from './Reports.module.css';
import own from './Claudia.module.css';
import bin from './RecycleBin.module.css';

// Reports › Recycle bin. Everything an admin deleted, newest first, with
// what went along with it (a job's line items and notes, a customer's sites),
// and a Put back button. A super admin's: the route and the server both say so.

const when = s => new Date(s).toLocaleString('en-NZ', {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
});
const plural = (n, kind) => `${n} ${kind.toLowerCase()}${n === 1 ? '' : 's'}`;

const FILTERS = [
  { key: 'bin', label: 'In the bin' },
  { key: 'all', label: 'Everything, put back included' },
];

export default function RecycleBinPage() {
  const { user } = useAuth();
  const allowed = isSuperAdmin(user);
  const [items, setItems] = useState([]);
  const [filter, setFilter] = useState('bin');
  const [open, setOpen] = useState(null);
  const [rows, setRows] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const { data } = await api.get('/recycle-bin', { params: { restored: filter === 'all' ? 1 : 0 } });
      setItems(data);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not load the recycle bin');
    } finally { setLoading(false); }
  }, [filter]);

  useEffect(() => { if (allowed) load(); else setLoading(false); }, [load, allowed]);

  const toggle = async id => {
    if (open === id) { setOpen(null); return; }
    setOpen(id);
    if (!rows[id]) {
      try {
        const { data } = await api.get(`/recycle-bin/${id}`);
        setRows(r => ({ ...r, [id]: data }));
      } catch {
        setRows(r => ({ ...r, [id]: [] }));
      }
    }
  };

  const restore = async item => {
    const what = `${item.kind.toLowerCase()}${item.label ? ` "${item.label}"` : ''}`;
    const extra = item.total > 1 ? ` and the ${item.total - 1} other record${item.total === 2 ? '' : 's'} deleted with it` : '';
    if (!window.confirm(`Put back the ${what}${extra}?`)) return;
    setBusy(item.id); setError(''); setNotice('');
    try {
      await api.post(`/recycle-bin/${item.id}/restore`);
      setNotice(`Put back: ${item.kind}${item.label ? ` ${item.label}` : ''}.`);
      await load();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not put it back');
    } finally { setBusy(null); }
  };

  if (!allowed) {
    return (
      <div className={styles.page}>
        <div className={styles.pageHeader}>
          <div className={styles.pageTitle}>Recycle bin</div>
          <Link to="/reports" className={styles.backLink}>← Reports</Link>
        </div>
        <div className={styles.emptySmall}>Only a super admin can open the recycle bin.</div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>Recycle bin</div>
          <div className={styles.pageSubtitle}>
            Everything deleted in the app, and everything that went with it. Put back brings it all back as it was.
          </div>
        </div>
        <Link to="/reports" className={styles.backLink}>← Reports</Link>
      </div>

      <div className={own.filters}>
        {FILTERS.map(f => (
          <button key={f.key} onClick={() => setFilter(f.key)}
            className={`${styles.periodBtn} ${filter === f.key ? styles.periodBtnActive : ''}`}>{f.label}</button>
        ))}
      </div>

      {error && <div className={styles.emptySmall} style={{ color: 'var(--color-error)' }}>{error}</div>}
      {notice && <div className={styles.emptySmall} style={{ color: 'var(--color-success, #166534)' }}>{notice}</div>}

      <div className={styles.card}>
        <div className={own.list}>
          {!loading && items.length === 0 && (
            <div className={styles.emptySmall}>
              {filter === 'bin' ? 'The recycle bin is empty.' : 'Nothing has been deleted yet.'}
            </div>
          )}
          {items.map(item => {
            const isOpen = open === item.id;
            return (
              <div key={item.id} className={own.item}>
                <div className={bin.head}>
                  <span className={own.when}>{when(item.deleted_at)}</span>
                  <button onClick={() => toggle(item.id)} aria-expanded={isOpen}
                    className={bin.open}>
                    <span className={own.who}>{item.kind}</span>
                    {item.label}
                    {item.also.length > 0 && (
                      <span className={own.meta}>
                        {' '}· with {item.also.map(a => plural(a.n, a.kind)).join(', ')}
                      </span>
                    )}
                  </button>
                  <span className={own.model}>by {item.deleted_by || 'someone'}</span>
                  <span>
                    {item.restored_at
                      ? <span className={`${own.badge} ${own.done}`}>Put back</span>
                      : <span className={own.badge}>In the bin</span>}
                  </span>
                  <span className={bin.action}>
                    {!item.restored_at && (
                      <button className={styles.btnSmall} disabled={busy === item.id}
                        onClick={() => restore(item)}>
                        {busy === item.id ? 'Putting back…' : 'Put back'}
                      </button>
                    )}
                  </span>
                </div>
                {isOpen && (
                  <div className={own.body}>
                    <div>
                      <div className={own.label}>Deleted together</div>
                      {!rows[item.id] ? <div className={own.meta}>Loading…</div> : (
                        <ul className={own.actions}>
                          {rows[item.id].map((r, i) => (
                            <li key={i}>{r.kind}: {r.label}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                    {item.restored_at && (
                      <div className={own.meta}>
                        Put back {when(item.restored_at)}{item.restored_by ? ` by ${item.restored_by}` : ''}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {loading && <div className={styles.emptySmall}>Loading…</div>}
        </div>
      </div>
    </div>
  );
}
