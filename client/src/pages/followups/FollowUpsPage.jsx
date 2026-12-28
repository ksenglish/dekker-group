import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../lib/api';
import styles from './FollowUps.module.css';

// Follow-ups (Kyle, 28/12/2026): the office's side of the automations in
// Settings › Automations. Quote nudges Claudia has drafted, money owed, after
// photos waiting to go on the website, and heat pump services coming up.
// Nothing here goes to a customer until somebody presses the button.

const TABS = [
  { key: 'nudges', label: 'Quote nudges' },
  { key: 'cash', label: 'Cash' },
  { key: 'gallery', label: 'Website gallery' },
  { key: 'service', label: 'Service plans' },
];

const money = c => `$${(Number(c || 0) / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const nzDate = d => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
const errorOf = (err, fallback) => err?.response?.data?.error || fallback;

export default function FollowUpsPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(t => t.key === params.get('tab')) ? params.get('tab') : 'nudges';
  return (
    <div className={styles.page}>
      <h1 className={styles.title}>Follow-ups</h1>
      <p className={styles.lead}>
        Quotes to nudge, money owed, photos for the website and heat pump services coming up.
        What goes out automatically is set in Settings › Automations.
      </p>
      <div className={styles.tabs} role="tablist">
        {TABS.map(t => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key}
            className={tab === t.key ? styles.tabOn : styles.tab}
            onClick={() => setParams({ tab: t.key })}>{t.label}</button>
        ))}
      </div>
      {tab === 'nudges' && <Nudges />}
      {tab === 'cash' && <Cash />}
      {tab === 'gallery' && <Gallery />}
      {tab === 'service' && <ServicePlans />}
    </div>
  );
}

// ── Quote nudges ────────────────────────────────────────────────────────────

function Nudges() {
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    api.get('/automations/quote-followups', { params: { status: 'draft' } })
      .then(r => setList(r.data)).catch(err => setError(errorOf(err, 'Could not load the follow-ups.')));
  }, []);
  useEffect(load, [load]);
  if (error) return <div className={styles.error}>{error}</div>;
  if (!list) return <p className={styles.muted}>Loading…</p>;
  if (!list.length) {
    return <div className={styles.empty}>No nudges waiting. Quotes not accepted 3 and 7 days after they were sent get one drafted here.</div>;
  }
  return list.map(f => <NudgeCard key={f.id} f={f} onDone={() => setList(l => l.filter(x => x.id !== f.id))} />);
}

function NudgeCard({ f, onDone }) {
  const [subject, setSubject] = useState(f.subject);
  const [body, setBody] = useState(f.body);
  const [to, setTo] = useState(f.to_email || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = subject !== f.subject || body !== f.body || to !== (f.to_email || '');

  async function act(kind) {
    setBusy(true); setError('');
    try {
      if (kind === 'send' && changed) {
        await api.put(`/automations/quote-followups/${f.id}`, { subject, body, to_email: to });
      }
      await api.post(`/automations/quote-followups/${f.id}/${kind}`);
      onDone();
    } catch (err) {
      setError(errorOf(err, 'That did not work. Please try again.'));
    } finally { setBusy(false); }
  }

  return (
    <section className={styles.card} aria-label={`Follow-up for ${f.quote_label}`}>
      <div className={styles.cardHead}>
        <div className={styles.cardTitle}>
          {f.quote_label} · {f.customer_name || 'Customer'} · {money(f.total)}
        </div>
        <div className={styles.muted}>
          Sent {nzDate(f.sent_at)} · {f.stage}-day nudge · <span className={styles.badge}>{f.written_by === 'claudia' ? 'Drafted by Claudia' : 'Standard wording'}</span>
        </div>
      </div>
      <label className={styles.label}>To
        <input className={styles.field} type="email" value={to} onChange={e => setTo(e.target.value)} placeholder="customer@example.com" />
      </label>
      <label className={styles.label}>Subject
        <input className={styles.field} value={subject} onChange={e => setSubject(e.target.value)} />
      </label>
      <label className={styles.label}>Message
        <textarea className={styles.field} rows={6} value={body} onChange={e => setBody(e.target.value)} />
      </label>
      <p className={styles.muted} style={{ marginTop: 6 }}>
        &ldquo;Hi (first name),&rdquo; goes before it, and a View your quote button and &ldquo;Thanks, The Dekker Group team&rdquo; after.
      </p>
      {error && <div className={styles.error} style={{ marginTop: 10 }}>{error}</div>}
      <div className={styles.row}>
        <button type="button" className={styles.btnPrimary} disabled={busy || !to || !subject.trim() || !body.trim()} onClick={() => act('send')}>
          {busy ? 'Sending…' : 'Send to customer'}
        </button>
        {f.link && <a className={styles.btn} href={f.link} target="_blank" rel="noreferrer">Open the quote</a>}
        {f.job_id && <Link className={styles.btn} to={`/jobs/${f.job_id}`}>Open the job</Link>}
        <button type="button" className={styles.btnQuiet} disabled={busy} onClick={() => act('dismiss')}>Don&rsquo;t send</button>
      </div>
    </section>
  );
}

// ── Cash ────────────────────────────────────────────────────────────────────

function Cash() {
  const [v, setV] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    api.get('/automations/cash').then(r => setV(r.data)).catch(err => setError(errorOf(err, 'Could not load the cash view.')));
  }, []);
  useEffect(load, [load]);

  async function pause(inv) {
    try {
      await api.put(`/automations/invoices/${inv.id}/chase`, { paused: !inv.chase_paused });
      load();
    } catch (err) { setError(errorOf(err, 'Could not change that.')); }
  }

  if (error) return <div className={styles.error}>{error}</div>;
  if (!v) return <p className={styles.muted}>Loading…</p>;
  const overdue = v.owed.buckets.filter(b => b.key !== 'not_due').reduce((a, b) => a + b.total, 0);
  return (
    <>
      <div className={styles.tiles}>
        <Tile label="Deposits waiting" value={money(v.deposits_due.total)} sub={`${v.deposits_due.count} invoice${v.deposits_due.count === 1 ? '' : 's'}`} />
        <Tile label="Owed, not due yet" value={money(v.owed.buckets.find(b => b.key === 'not_due')?.total)} />
        <Tile label="Overdue" value={money(overdue)} sub={v.owed.buckets.filter(b => b.key !== 'not_due').map(b => `${b.label.replace(' overdue', '')}: ${money(b.total)}`).join('\n')} />
        <Tile label="Due in the next 7 days" value={money(v.due_this_week.total)} sub={`${v.due_this_week.count} invoice${v.due_this_week.count === 1 ? '' : 's'}`} />
        <Tile label="Paid in the last 7 days" value={money(v.paid_last_7_days)} />
      </div>
      <InvoiceTable title="Deposits waiting to be paid" rows={v.deposits_due.invoices} onPause={pause} />
      <InvoiceTable title="Money owed" rows={v.owed.invoices} onPause={pause} />
      <p className={styles.muted}>
        Reminders go out on the days set in Settings › Automations, when the overdue reminders are switched on.
        Pause one to stop reminders on that invoice, for example while a payment plan is agreed.
      </p>
    </>
  );
}

function Tile({ label, value, sub }) {
  return (
    <div className={styles.tile}>
      <div className={styles.tileLabel}>{label}</div>
      <div className={styles.tileValue}>{value}</div>
      {sub && <div className={styles.tileSub}>{sub}</div>}
    </div>
  );
}

function InvoiceTable({ title, rows, onPause }) {
  return (
    <>
      <h2 className={styles.h2}>{title}</h2>
      {!rows.length ? <div className={styles.empty}>None.</div> : (
        <table className={styles.table}>
          <thead><tr>
            <th>Invoice</th><th>Customer</th><th className={styles.num}>Owing</th><th>Due</th>
            <th className={styles.hideNarrow}>Last reminder</th><th aria-label="Reminders" />
          </tr></thead>
          <tbody>
            {rows.map(i => (
              <tr key={i.id}>
                <td>{i.job_id ? <Link to={`/jobs/${i.job_id}`}>{i.number}</Link> : i.number}</td>
                <td>{i.customer_name}</td>
                <td className={styles.num}>{money(i.owing)}</td>
                <td className={i.days_overdue > 0 ? styles.late : ''}>
                  {nzDate(i.due_date)}{i.days_overdue > 0 ? ` · ${i.days_overdue} days late` : ''}
                </td>
                <td className={styles.hideNarrow}>
                  {i.last_chase != null ? `${i.last_chase}-day, ${nzDate(i.last_chased_at)}` : (i.has_email ? '—' : 'No email address')}
                </td>
                <td>
                  <button type="button" className={styles.btnQuiet} onClick={() => onPause(i)}>
                    {i.chase_paused ? 'Resume reminders' : 'Pause reminders'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

// ── Gallery ─────────────────────────────────────────────────────────────────

function Gallery() {
  const [status, setStatus] = useState('pending');
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setList(null);
    api.get('/automations/gallery', { params: { status } })
      .then(r => setList(r.data)).catch(err => setError(errorOf(err, 'Could not load the gallery.')));
  }, [status]);
  return (
    <>
      <div className={styles.row} style={{ marginTop: 0, marginBottom: 14 }}>
        {[['pending', 'Waiting'], ['published', 'On the website'], ['hidden', 'Not used']].map(([k, l]) => (
          <button key={k} type="button" className={status === k ? styles.btnPrimary : styles.btn} onClick={() => setStatus(k)}>{l}</button>
        ))}
      </div>
      <p className={styles.muted} style={{ marginBottom: 12 }}>
        After photos from finished jobs (the Post-Install photos). Nothing goes on the website until you publish it.
        The website shows the photo and its caption only: no names or addresses.
      </p>
      {error && <div className={styles.error}>{error}</div>}
      {!list ? <p className={styles.muted}>Loading…</p> : !list.length ? <div className={styles.empty}>No photos here.</div> : (
        <div className={styles.photos}>
          {list.map(g => <PhotoCard key={g.id} g={g} onDone={() => setList(l => l.filter(x => x.id !== g.id))} />)}
        </div>
      )}
    </>
  );
}

function PhotoCard({ g, onDone }) {
  const [src, setSrc] = useState(g.media_url || '');
  const [caption, setCaption] = useState(g.caption || [String(g.job_type || '').replace(/_/g, ' '), g.suburb].filter(Boolean).join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (g.media_url || !g.attachment_id) return undefined;
    let url = '';
    api.get(`/jobs/${g.job_id}/attachments/${g.attachment_id}/data`, { responseType: 'blob' })
      .then(r => { url = URL.createObjectURL(r.data); setSrc(url); }).catch(() => {});
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [g]);
  async function act(kind) {
    setBusy(true); setError('');
    try {
      await api.post(`/automations/gallery/${g.id}/${kind}`, kind === 'publish' ? { caption } : {});
      onDone();
    } catch (err) { setError(errorOf(err, 'That did not work.')); } finally { setBusy(false); }
  }
  return (
    <div className={styles.photo}>
      {src ? <img src={src} alt={caption || 'After photo'} /> : <div style={{ aspectRatio: '4 / 3', background: '#f1f5f9' }} />}
      <div className={styles.photoBody}>
        <div className={styles.muted}>{g.job_label} · {g.customer_name}</div>
        {g.status !== 'published' && (
          <label className={styles.label} style={{ marginTop: 0 }}>Caption on the website
            <input className={styles.field} value={caption} maxLength={200} onChange={e => setCaption(e.target.value)} />
          </label>
        )}
        {g.status === 'published' && <div>{g.caption}</div>}
        {error && <div className={styles.error}>{error}</div>}
        <div className={styles.row} style={{ marginTop: 'auto' }}>
          {g.status !== 'published' && <button type="button" className={styles.btnPrimary} disabled={busy} onClick={() => act('publish')}>Publish</button>}
          {g.status !== 'hidden' && <button type="button" className={styles.btnQuiet} disabled={busy} onClick={() => act('hide')}>{g.status === 'published' ? 'Take down' : 'Don\u2019t use'}</button>}
        </div>
      </div>
    </div>
  );
}

// ── Service plans ───────────────────────────────────────────────────────────

const PLAN_LABEL = { scheduled: 'Reminder not sent yet', emailed: 'Emailed, waiting for a date', picked: 'Date picked: book it', booked: 'Booked', cancelled: 'Cancelled' };

function ServicePlans() {
  const [filter, setFilter] = useState('open');
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    api.get('/automations/service-plans', { params: { filter } })
      .then(r => setList(r.data)).catch(err => setError(errorOf(err, 'Could not load the service plans.')));
  }, [filter]);
  useEffect(load, [load]);
  async function set(p, status) {
    try { await api.put(`/automations/service-plans/${p.id}`, { status }); load(); }
    catch (err) { setError(errorOf(err, 'Could not change that.')); }
  }
  return (
    <>
      <div className={styles.row} style={{ marginTop: 0, marginBottom: 14 }}>
        <button type="button" className={filter === 'open' ? styles.btnPrimary : styles.btn} onClick={() => setFilter('open')}>Coming up</button>
        <button type="button" className={filter === 'all' ? styles.btnPrimary : styles.btn} onClick={() => setFilter('all')}>All</button>
      </div>
      <p className={styles.muted} style={{ marginBottom: 12 }}>
        Every finished heat pump install gets a service reminder 12 months on. When the service reminders are on,
        the customer is emailed a link to pick a day three weeks before; their pick lands here and on the To-Do list.
      </p>
      {error && <div className={styles.error}>{error}</div>}
      {!list ? <p className={styles.muted}>Loading…</p> : !list.length ? <div className={styles.empty}>No service plans yet.</div> : (
        <table className={styles.table}>
          <thead><tr><th>Due</th><th>Customer</th><th className={styles.hideNarrow}>Install</th><th>Where it&rsquo;s at</th><th aria-label="Actions" /></tr></thead>
          <tbody>
            {list.map(p => (
              <tr key={p.id}>
                <td>{nzDate(p.due_date)}</td>
                <td>{p.customer_name}{p.site_address ? <div className={styles.muted}>{p.site_address}</div> : null}</td>
                <td className={styles.hideNarrow}><Link to={`/jobs/${p.job_id}`}>{p.job_label}</Link></td>
                <td>
                  {PLAN_LABEL[p.status]}{p.picked_date ? ` (${nzDate(p.picked_date)})` : ''}
                  {!p.has_email && p.status === 'scheduled' ? <div className={styles.muted}>No email address: ring them</div> : null}
                  {p.note ? <div className={styles.muted}>&ldquo;{p.note}&rdquo;</div> : null}
                </td>
                <td>
                  {p.status !== 'booked' && p.status !== 'cancelled' && <button type="button" className={styles.btn} onClick={() => set(p, 'booked')}>Mark booked</button>}
                  {p.status !== 'cancelled' && <button type="button" className={styles.btnQuiet} onClick={() => set(p, 'cancelled')}>Cancel</button>}
                  {p.status === 'cancelled' && <button type="button" className={styles.btnQuiet} onClick={() => set(p, 'scheduled')}>Restore</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
