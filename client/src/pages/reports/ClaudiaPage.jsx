import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import api from '../../lib/api';
import { formatJobNumber } from '../../lib/formatJobNumber';
import styles from './Reports.module.css';
import own from './Claudia.module.css';

// Everything that has been asked of Claudia: who asked, what, what she
// answered and what she changed, which model did it, and what it cost.
// Admin only (the route and the server both say so).

const usd = n => 'US$' + (Number(n) || 0).toFixed(Number(n) >= 1 ? 2 : 4);
const when = s => new Date(s).toLocaleString('en-NZ', {
  day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
});
const STATUS = {
  done: 'Done', failed: 'Failed', paused: 'Paused', working: 'Working', queued: 'Waiting',
};
const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'actions', label: 'Changed something' },
  { key: 'failed', label: 'Failed or paused' },
];

export default function ClaudiaPage() {
  const [status, setStatus] = useState(null);
  const [items, setItems] = useState([]);
  const [more, setMore] = useState(true);
  const [open, setOpen] = useState(null);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState(null);
  const [showChanges, setShowChanges] = useState(false);

  const load = useCallback(async before => {
    setLoading(true); setError('');
    try {
      const { data } = await api.get('/claudia/requests', { params: { before } });
      setItems(list => (before ? [...list, ...data] : data));
      setMore(data.length === 50);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not load Claudia\'s requests');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    load();
    api.get('/claudia/status').then(r => setStatus(r.data)).catch(() => {});
    api.get('/claudia/notes').then(r => setNotes(r.data)).catch(() => {});
  }, [load]);

  const shown = items.filter(r => (
    filter === 'actions' ? (r.actions || []).length > 0
      : filter === 'failed' ? ['failed', 'paused'].includes(r.status)
        : true));
  const month = status?.this_month;

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>Claudia</div>
          <div className={styles.pageSubtitle}>
            Every request made to Claudia, with her answer and anything she changed
          </div>
        </div>
        <Link to="/reports" className={styles.backLink}>← Reports</Link>
      </div>

      {status && (
        <div className={styles.statsRow}>
          <div className={styles.statCard}>
            <div className={styles.statValue}>
              {!status.configured ? 'Off' : status.paused_until ? 'Paused' : status.claudia ? 'On' : 'No account'}
            </div>
            <div className={styles.statLabel}>
              {!status.configured ? 'Not switched on on the server'
                : status.paused_until ? `Spend limit reached, trying again ${when(status.paused_until)}`
                  : status.claudia ? 'Answering requests' : 'CLAUDIA_USER_EMAIL matches no active user'}
            </div>
          </div>
          {month && (
            <>
              <div className={styles.statCard}>
                <div className={styles.statValue}>{month.requests}</div>
                <div className={styles.statLabel}>
                  Requests this month · {month.simple} Haiku, {month.standard} Sonnet, {month.complex || 0} Opus
                </div>
              </div>
              <div className={styles.statCard}>
                <div className={styles.statValue}>{usd(month.cost_usd)}</div>
                <div className={styles.statLabel}>Estimated cost this month, excl. GST</div>
              </div>
              <div className={styles.statCard}>
                <div className={styles.statValue}>{month.handed_up} / {month.failed}</div>
                <div className={styles.statLabel}>Handed up a step / failed</div>
              </div>
            </>
          )}
        </div>
      )}

      {notes && (
        <div className={styles.card} style={{ marginBottom: 16 }}>
          <div className={own.notes}>
            <div className={own.notesHead}>
              <div className={own.label}>Claudia's notes</div>
              <div className={own.meta}>
                {notes.updated_at && notes.content ? `Last changed ${when(notes.updated_at)} · ` : ''}
                {notes.content.length.toLocaleString()} of {notes.limit.toLocaleString()} characters
              </div>
            </div>
            <div className={own.meta} style={{ marginBottom: 8 }}>
              What the team has taught her. She writes these herself and reads them every time she's asked something.
            </div>
            {notes.content
              ? <div className={own.text}>{notes.content}</div>
              : <div className={own.meta}>Nothing yet. Tell her how you'd like something done from now on, and she'll note it here.</div>}
            {notes.history.length > 0 && (
              <button className={own.notesToggle} onClick={() => setShowChanges(v => !v)} aria-expanded={showChanges}>
                {showChanges ? 'Hide changes' : `Show changes (${notes.history.length})`}
              </button>
            )}
            {showChanges && (
              <ul className={own.changes}>
                {notes.history.map(h => (
                  <li key={h.id}>
                    <span className={own.when}>{when(h.changed_at)}</span>
                    {' '}{h.reason || 'Rewrote her notes'}
                    {h.asked_by_name ? <span className={own.meta}> · asked by {h.asked_by_name}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <div className={own.filters}>
        {FILTERS.map(f => (
          <button key={f.key} onClick={() => setFilter(f.key)}
            className={`${styles.periodBtn} ${filter === f.key ? styles.periodBtnActive : ''}`}>{f.label}</button>
        ))}
      </div>

      {error && <div className={styles.emptySmall} style={{ color: 'var(--color-error)' }}>{error}</div>}

      <div className={styles.card}>
        <div className={own.list}>
          {!loading && shown.length === 0 && (
            <div className={styles.emptySmall}>
              {items.length ? 'None of these match.' : 'Nobody has asked Claudia anything yet. Assign her a to-do, or tick her under Notify on a job note.'}
            </div>
          )}
          {shown.map(r => {
            const isOpen = open === r.id;
            const job = r.job_number != null || r.external_ref ? formatJobNumber(r) : null;
            return (
              <div key={r.id} className={own.item}>
                <button className={own.head} onClick={() => setOpen(isOpen ? null : r.id)} aria-expanded={isOpen}>
                  <span className={own.when}>{when(r.created_at)}</span>
                  <span className={own.ask}>
                    <span className={own.who}>{r.requested_by_name || 'Someone'}</span>
                    {r.request_text.split('\n')[0]}
                  </span>
                  <span className={own.model}>
                    {r.tier === 'simple' ? 'Haiku' : r.tier === 'standard' ? 'Sonnet' : r.tier === 'complex' ? 'Opus' : '–'}
                    {r.handed_up ? ' (handed up)' : ''}
                    {(r.actions || []).length ? ` · ${(r.actions || []).length} change${r.actions.length === 1 ? '' : 's'}` : ''}
                  </span>
                  <span><span className={`${own.badge} ${own[r.status] || ''}`}>{STATUS[r.status] || r.status}</span></span>
                  <span className={own.cost}>{usd(r.cost_usd)}</span>
                </button>
                {isOpen && (
                  <div className={own.body}>
                    <div>
                      <div className={own.label}>Asked{job ? ` · ${job}` : ''}</div>
                      <div className={own.text}>{r.request_text}</div>
                      {r.job_id && <Link to={`/jobs/${r.job_id}`}>Open {job || 'the job'} →</Link>}
                    </div>
                    <div>
                      <div className={own.label}>Claudia's answer</div>
                      <div className={own.text}>{r.reply || (r.status === 'done' ? '(none)' : 'No answer yet.')}</div>
                    </div>
                    <div>
                      <div className={own.label}>What she changed</div>
                      {(r.actions || []).length === 0 ? <div className={own.meta}>Nothing: she only looked things up.</div> : (
                        <ul className={own.actions}>
                          {r.actions.map((a, i) => (
                            <li key={i} className={a.ok ? '' : own.actionFailed}>
                              {a.summary || a.tool}{a.ok ? '' : ' (failed)'}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div className={own.meta}>
                      {r.model || 'No model yet'}
                      {r.routed_by ? ` · sorted by ${r.routed_by === 'rule' ? 'a fixed rule' : 'Haiku'}` : ''}
                      {r.attempts > 1 ? ` · ${r.attempts} attempts` : ''}
                      {r.finished_at ? ` · finished ${when(r.finished_at)}` : ''}
                      {r.error ? ` · ${r.error}` : ''}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {loading && <div className={styles.emptySmall}>Loading…</div>}
          {!loading && more && items.length > 0 && (
            <div className={own.more}>
              <button className={styles.btnSmall} onClick={() => load(items[items.length - 1].cursor)}>Show older</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
