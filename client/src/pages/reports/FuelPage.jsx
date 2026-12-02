import { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { toLocalDateStr } from '../../lib/date';
import styles from './Reports.module.css';

// What the team put in the tanks, and who.
//
// Fuel receipts arrive in the office mailbox several times a day with a team
// member's name on them, no job number, and a tank of fuel. Every one of them
// used to be read by the model, found to have no job, and dropped into PDF
// Check for somebody to file by hand — and there was no way to answer "how
// much fuel did Jesse buy last month", which is the only question anybody
// actually asks of them.
//
// The receipts are read on arrival now, filed into a folder of the member's
// own, and the fill recorded. This is the page that adds them up.

const fmt = c => '$' + ((Number(c) || 0) / 100).toLocaleString('en-NZ',
  { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const litres = l => (Number(l) || 0).toLocaleString('en-NZ',
  { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' L';

// What a litre came to over a stretch, worked out from the money and the
// litres rather than averaging the pump prices — a $200 fill and a $20 fill
// are not the same weight.
const perLitre = (cents, l) => (!l || !cents ? null : '$' + (cents / 100 / l).toFixed(3) + '/L');

// A fill the receipt put no name on, which is what the Gull app sends: the
// same document without the Team, the Member or the mobile. They are counted
// together until somebody says whose they are, which is usually one person.
const APP_MEMBER = 'gull-app';

const MONDAY = d => {
  const out = new Date(d);
  // Sunday is the end of the week here, not the start of one.
  out.setDate(out.getDate() - ((out.getDay() + 6) % 7));
  return out;
};

// The ranges somebody actually asks for.
function presets() {
  const now = new Date();
  const iso = d => toLocalDateStr(d);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const yearStart = new Date(now.getFullYear(), 0, 1);
  const back = (n) => { const d = new Date(now); d.setMonth(d.getMonth() - n); return d; };
  return [
    { label: 'This week', from: iso(MONDAY(now)), to: iso(now), group: 'day' },
    { label: 'This month', from: iso(monthStart), to: iso(now), group: 'week' },
    { label: 'This year', from: iso(yearStart), to: iso(now), group: 'month' },
    { label: 'Last 12 months', from: iso(back(12)), to: iso(now), group: 'month' },
  ];
}

const GROUPS = [
  { key: 'day', label: 'By day' },
  { key: 'week', label: 'By week' },
  { key: 'month', label: 'By month' },
  { key: 'year', label: 'By year' },
];

// A period's own label. The key is the first day of it, so a week reads as
// the week it begins and a month as the month it is.
function periodLabel(period, group) {
  const [y, m, d] = String(period).split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  if (group === 'year') return String(y);
  if (group === 'month') return date.toLocaleDateString('en-NZ', { month: 'long', year: 'numeric' });
  if (group === 'week') return 'w/c ' + date.toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' });
  return date.toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' });
}

function Stat({ label, value, sub }) {
  return (
    <div className={styles.statCard}>
      <div className={styles.statValue}>{value}</div>
      <div className={styles.statLabel}>{label}</div>
      {sub && <div className={styles.flagMeta} style={{ marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

export default function FuelPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  // The range and grouping somebody was last looking at. Re-entering a report
  // and finding it reset to something else is the thing that makes a report
  // not get used.
  const prefsKey = user ? `fuel_report_${user.id}` : null;
  const saved = (() => {
    try { return prefsKey ? JSON.parse(localStorage.getItem(prefsKey)) || {} : {}; } catch { return {}; }
  })();
  const fallback = presets()[2];

  const [from, setFrom] = useState(saved.from || fallback.from);
  const [to, setTo] = useState(saved.to || fallback.to);
  const [group, setGroup] = useState(
    GROUPS.some(g => g.key === saved.group) ? saved.group : fallback.group);
  const [who, setWho] = useState(null);

  const [data, setData] = useState(null);
  const [members, setMembers] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [rescan, setRescan] = useState('');

  useEffect(() => {
    if (!prefsKey) return;
    try { localStorage.setItem(prefsKey, JSON.stringify({ from, to, group })); } catch { /* private mode */ }
  }, [prefsKey, from, to, group]);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const params = { from, to, group };
      const [summary, mem] = await Promise.all([
        api.get('/fuel/summary', { params }),
        api.get('/fuel/members'),
      ]);
      setData(summary.data);
      setMembers(mem.data);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not load the fuel report.');
    }
    setLoading(false);
  }, [from, to, group]);

  useEffect(() => { load(); }, [load]);

  // Only fetched when there is somebody to point at a member, which on most
  // days is nobody.
  const unlinked = members.filter(m => !m.user_id);
  useEffect(() => {
    if (!isAdmin || !unlinked.length || users.length) return;
    api.get('/users').then(r => setUsers(r.data.filter(u => u.is_active !== false)))
      .catch(() => { /* the picker just stays empty */ });
  }, [isAdmin, unlinked.length, users.length]);

  async function link(memberKey, userId) {
    setBusy(memberKey);
    try {
      await api.put(`/fuel/members/${encodeURIComponent(memberKey)}`, { user_id: userId });
      await load();
    } catch (e) {
      setError(e.response?.data?.error || 'Could not link that member.');
    }
    setBusy('');
  }

  // The receipts that were already here.
  //
  // Everything that arrived before this report existed went to PDF Check, and
  // the litres are still printed on every one of them. This opens them and
  // reads them — in code, so there is nothing to pay and nothing to wait for
  // but the reading. A batch at a time until there is nothing left to look
  // at, so a year of them is one press rather than twelve.
  async function findOld() {
    setBusy('rescan'); setError('');
    let examined = 0, found = 0;
    try {
      for (let pass = 0; pass < 60; pass++) {
        const { data: r } = await api.post('/fuel/rescan', {});
        examined += r.examined; found += r.recorded;
        setRescan(`Read ${examined} document${examined === 1 ? '' : 's'}…`
          + (found ? ` ${found} fill${found === 1 ? '' : 's'} so far.` : ''));
        if (!r.examined || !r.remaining) break;
      }
      setRescan(found
        ? `${found} fill${found === 1 ? '' : 's'} found in ${examined} document${examined === 1 ? '' : 's'} and added to the report.`
        : `Nothing to add — none of the ${examined} document${examined === 1 ? '' : 's'} was a fuel receipt.`);
      await load();
    } catch (e) {
      setError(e.response?.data?.error || 'Could not read the documents already here.');
    }
    setBusy('');
  }

  // Every fill in the range, one row each, as a file. The whole point of the
  // report is to be able to hand somebody the numbers.
  async function exportCsv() {
    setBusy('csv');
    try {
      const { data: rows } = await api.get('/fuel/purchases', { params: { from, to, limit: 1000 } });
      const cell = v => {
        const s = v === null || v === undefined ? '' : String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const head = ['Date', 'Time', 'Team member', 'On receipt', 'Site', 'Fuel',
        'Litres', 'Price per litre', 'Total incl GST', 'GST', 'Card', 'Reference'];
      const body = rows.map(r => {
        const when = new Date(r.purchased_at);
        return [
          toLocalDateStr(when),
          when.toLocaleTimeString('en-NZ', { hour: '2-digit', minute: '2-digit' }),
          r.user_name || r.member_name, r.member_name, r.site, r.grade,
          r.litres === null ? '' : Number(r.litres).toFixed(3),
          r.price_per_litre_tenths ? (r.price_per_litre_tenths / 1000).toFixed(3) : '',
          ((r.total_cents || 0) / 100).toFixed(2),
          ((r.gst_cents || 0) / 100).toFixed(2),
          r.card_last4, r.reference,
        ].map(cell).join(',');
      });
      const csv = [head.join(','), ...body].join('\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url; a.download = `fuel-${from}-to-${to}.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not export those fills.');
    }
    setBusy('');
  }

  const totals = data?.totals;

  // The period rows, for the team or for one person. The per-person figures
  // came back with the summary, so picking somebody costs no request.
  const periodRows = useMemo(() => {
    if (!data) return [];
    if (!who) return data.periods;
    const mine = data.grid.filter(g => g.key === who);
    return data.periods.map(p => {
      const hit = mine.find(g => g.period === p.period);
      return {
        period: p.period, fills: null,
        litres: hit?.litres || 0, total_cents: hit?.total_cents || 0,
      };
    });
  }, [data, who]);

  const peak = Math.max(1, ...periodRows.map(p => Number(p.total_cents) || 0));
  const chosen = data?.members.find(m => m.key === who);

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>Fuel</div>
          <div className={styles.pageSubtitle}>
            Every fill read off the receipt that arrived for it — who bought it, how many
            litres and what it cost. The receipts themselves are filed under each team
            member in <Link to="/reports/costs">Operating Costs</Link>, in Fuel.
          </div>
        </div>
        <Link to="/reports" className={styles.backLink}>← Reports</Link>
      </div>

      <div className={styles.dateRange} style={{ marginBottom: 12 }}>
        <label style={{ fontSize: 12.5 }}>
          From{' '}
          <input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)}
            className={styles.dateInput} />
        </label>
        <label style={{ fontSize: 12.5 }}>
          to{' '}
          <input type="date" value={to} min={from} onChange={e => setTo(e.target.value)}
            className={styles.dateInput} />
        </label>
        <button className={styles.btnSmall} onClick={exportCsv} disabled={busy === 'csv'}>
          {busy === 'csv' ? 'Exporting…' : 'Export fills (CSV)'}
        </button>
      </div>

      <div className={styles.periodToggle} style={{ marginBottom: 18 }}>
        {presets().map(p => (
          <button key={p.label}
            className={from === p.from && to === p.to ? styles.periodBtnActive : styles.periodBtn}
            onClick={() => { setFrom(p.from); setTo(p.to); setGroup(p.group); }}>
            {p.label}
          </button>
        ))}
        <span style={{ width: 12 }} />
        {GROUPS.map(g => (
          <button key={g.key}
            className={group === g.key ? styles.periodBtnActive : styles.periodBtn}
            onClick={() => setGroup(g.key)}>
            {g.label}
          </button>
        ))}
      </div>

      {error && <div className={styles.emptySmall} style={{ color: 'var(--color-error)' }}>{error}</div>}
      {loading && <div className={styles.emptySmall}>Adding up the fills…</div>}

      {!loading && data && (
        <>
          <div className={styles.statsRow}>
            <Stat label="Fuel" value={litres(totals.litres)}
              sub={`${totals.fills} fill${totals.fills === 1 ? '' : 's'}`} />
            <Stat label="Spend (incl GST)" value={fmt(totals.total_cents)}
              sub={`${fmt(totals.gst_cents)} of it GST`} />
            <Stat label="Average" value={perLitre(Number(totals.total_cents), totals.litres) || '—'}
              sub="across the range" />
            <Stat label="Team members" value={data.members.length}
              sub={totals.unmatched_fills > 0
                ? `${totals.unmatched_fills} fill${totals.unmatched_fills === 1 ? '' : 's'} against a name only`
                : 'all matched to people'} />
          </div>

          {/* Documents that were scanned before any of this existed. There
              are months of them in PDF Check — every fuel receipt that ever
              arrived — and the PDF still says who bought the fuel and how
              much. Offered rather than done quietly, because it rewrites what
              the model made of those documents. */}
          {isAdmin && (data.pending > 0 || rescan) && (
            <div className={styles.card}>
              <div className={styles.cardHeader}><h2>Receipts filed before this report</h2></div>
              <div style={{ padding: '4px 20px 16px' }}>
                <div className={styles.flagMeta} style={{ marginBottom: 10 }}>
                  {data.pending > 0
                    ? `${data.pending} scanned document${data.pending === 1 ? '' : 's'} ${data.pending === 1 ? 'has' : 'have'} never been read for fuel — everything that arrived before this page existed. Reading them costs nothing: the PDFs are opened here, not sent anywhere.`
                    : 'Every document already here has been read for fuel.'}
                </div>
                {rescan && <div className={styles.flagMeta} style={{ marginBottom: 10 }}><strong>{rescan}</strong></div>}
                {data.pending > 0 && (
                  <button className={styles.btnSmall} onClick={findOld} disabled={busy === 'rescan'}>
                    {busy === 'rescan' ? 'Reading…' : 'Find the fuel in them'}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* A member Gull has billed us for who is not anybody on the Users
              page. Their fills still count — under the name on the card — but
              they cannot be reported on by person until somebody says who it
              is, so it is asked here rather than left to be noticed. */}
          {isAdmin && unlinked.length > 0 && (
            <div className={styles.card} style={{ borderColor: '#fed7aa', background: '#fffbeb' }}>
              <div className={styles.cardHeader}>
                <h2>
                  {unlinked.length} {unlinked.length === 1 ? 'lot' : 'lots'} of fuel not matched to a person
                </h2>
              </div>
              <div style={{ padding: '4px 20px 16px' }}>
                <div className={styles.flagMeta} style={{ marginBottom: 10 }}>
                  The fills are recorded and counted either way — under the name the receipt
                  printed, or together where it printed none. Saying who
                  each one is applies to the fills already recorded as well as the ones to come.
                </div>
                {unlinked.map(m => (
                  <div key={m.member_key}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '6px 0' }}>
                    <strong style={{ minWidth: 150 }}>{m.display_name}</strong>
                    <span className={styles.flagMeta}>
                      {m.member_key === APP_MEMBER
                        ? 'bought through the app, which prints no name · '
                        : 'the name on the card · '}
                      {m.fills} fill{m.fills === 1 ? '' : 's'} · {fmt(m.total_cents)}
                    </span>
                    <select className={styles.dateInput} defaultValue=""
                      disabled={busy === m.member_key}
                      onChange={e => e.target.value && link(m.member_key, e.target.value)}>
                      <option value="">This is…</option>
                      {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className={styles.card}>
            <div className={styles.cardHeader}>
              <h2>By team member</h2>
              {who && (
                <button className={styles.btnSmall} onClick={() => setWho(null)}>
                  Show the whole team
                </button>
              )}
            </div>
            {data.members.length === 0 ? (
              <div className={styles.emptySmall}>
                No fuel receipts in this range. They arrive in the office mailbox and are
                read on the way in, so this fills itself as the team fills up.
              </div>
            ) : (
              <>
                <div className={styles.fuelHeader}>
                  <span>Team member</span>
                  <span className={styles.tRight}>Fills</span>
                  <span className={styles.tRight}>Litres</span>
                  <span className={styles.tRight}>Spend</span>
                  <span className={styles.tRight}>Per litre</span>
                  <span className={styles.tRight}>Share</span>
                  <span>Last fill</span>
                </div>
                {data.members.map(m => {
                  const share = Number(totals.total_cents)
                    ? Math.round((Number(m.total_cents) / Number(totals.total_cents)) * 100) : 0;
                  return (
                    <div key={m.key}
                      className={`${styles.fuelRow} ${who === m.key ? styles.fuelRowOn : ''}`}
                      onClick={() => setWho(who === m.key ? null : m.key)}
                      title="Show this person's fills period by period">
                      <div>
                        <div className={styles.flagName}>{m.name}</div>
                        {m.unmatched && (
                          <div className={styles.flagMeta}>
                            {m.key === `member:${APP_MEMBER}`
                              ? 'bought through the Gull app, which prints no name'
                              : 'the name on the card, not a person yet'}
                          </div>
                        )}
                      </div>
                      <div className={styles.fuelCell} data-label="Fills">{m.fills}</div>
                      <div className={styles.fuelCell} data-label="Litres">
                        {litres(m.litres)}
                      </div>
                      <div className={styles.fuelCell} data-label="Spend"
                        style={{ fontWeight: 600 }}>
                        {fmt(m.total_cents)}
                      </div>
                      <div className={styles.fuelCell} data-label="Per litre">
                        {perLitre(Number(m.total_cents), m.litres) || '—'}
                      </div>
                      <div className={styles.fuelCell} data-label="Share">{share}%</div>
                      <div className={styles.fuelCell} data-label="Last fill">
                        {m.last_fill
                          ? new Date(m.last_fill).toLocaleDateString('en-NZ',
                            { day: 'numeric', month: 'short', year: 'numeric' })
                          : '—'}
                      </div>
                    </div>
                  );
                })}
              </>
            )}
          </div>

          <div className={styles.card}>
            <div className={styles.cardHeader}>
              <h2>{chosen ? `${chosen.name}, ${GROUPS.find(g => g.key === group).label.toLowerCase()}`
                : GROUPS.find(g => g.key === group).label}</h2>
            </div>
            {periodRows.length === 0 ? (
              <div className={styles.emptySmall}>Nothing in this range.</div>
            ) : (
              <>
                <div className={styles.fuelPeriodHeader}>
                  <span>Period</span>
                  <span className={styles.tRight}>Litres</span>
                  <span className={styles.tRight}>Spend</span>
                  <span />
                </div>
                {periodRows.map(p => (
                  <div key={p.period} className={styles.fuelPeriodRow}>
                    <div>{periodLabel(p.period, group)}</div>
                    <div className={styles.fuelCell} data-label="Litres">
                      {litres(p.litres)}
                    </div>
                    <div className={styles.fuelCell} data-label="Spend"
                      style={{ fontWeight: 600 }}>
                      {fmt(p.total_cents)}
                    </div>
                    {/* The shape of it, which a column of figures does not give you. */}
                    <div className={styles.fuelBarWrap}>
                      <div className={styles.fuelBar}
                        style={{ width: `${Math.max(2, (Number(p.total_cents) / peak) * 100)}%` }} />
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
