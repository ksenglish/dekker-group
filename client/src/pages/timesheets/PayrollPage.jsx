import { useState, useEffect, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { toLocalDateStr } from '../../lib/date';
import styles from './Timesheets.module.css';
import own from './Payroll.module.css';

// The week's hours for payroll, and the Export to Smartly file.
//
// It replaces the spreadsheet the office has been building by hand: each
// person's hours by day, a total for each, and a total at the bottom. The
// tick boxes choose who goes to Smartly; contractors are paid another way,
// so they are left unticked and drop out of both the table and the file.
//
// Who is ticked starts from who has a Smartly code, and is remembered on this
// computer after that.

const TICKS_KEY = 'dekker.payroll.ticked';
const day = s => new Date(`${s}T00:00:00`);
const addDays = (s, n) => { const d = day(s); d.setDate(d.getDate() + n); return toLocalDateStr(d); };
function mondayOf(s) {
  const d = s ? day(s) : new Date();
  const dow = d.getDay();
  d.setDate(d.getDate() - (dow === 0 ? 6 : dow - 1));
  return toLocalDateStr(d);
}
const fmt = n => (n ? n.toFixed(2) : '–');
const label = from => {
  const opts = { day: 'numeric', month: 'long' };
  return `${day(from).toLocaleDateString('en-NZ', opts)} – ${day(addDays(from, 6)).toLocaleDateString('en-NZ', { ...opts, year: 'numeric' })}`;
};

function readTicks() {
  try { return JSON.parse(localStorage.getItem(TICKS_KEY)) || {}; } catch { return {}; }
}

export default function PayrollPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const from = mondayOf(params.get('week'));
  const to = addDays(from, 6);
  const days = useMemo(() => [...Array(7)].map((_, i) => addDays(from, i)), [from]);

  const [people, setPeople] = useState([]);
  const [ticks, setTicks] = useState(readTicks);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    setLoading(true); setError('');
    api.get('/payroll/week', { params: { from, to } })
      .then(r => { if (!gone) setPeople(r.data); })
      .catch(err => { if (!gone) setError(err.response?.data?.error || 'Could not load the hours'); })
      .finally(() => { if (!gone) setLoading(false); });
    return () => { gone = true; };
  }, [from, to]);

  if (!['admin', 'office'].includes(user?.role)) {
    return <div className={styles.page}><h1 className={styles.pageTitle}>Payroll</h1><p>This is for admin and office accounts.</p></div>;
  }

  const isTicked = p => (p.user_id in ticks ? ticks[p.user_id] : !!p.smartly_employee_code);
  const setTick = (id, on) => setTicks(t => {
    const next = { ...t, [id]: on };
    localStorage.setItem(TICKS_KEY, JSON.stringify(next));
    return next;
  });
  const ticked = people.filter(isTicked);
  const leftOut = people.filter(p => !isTicked(p));
  const dayTotal = d => ticked.reduce((s, p) => s + (p.days[d] || 0), 0);
  const grand = ticked.reduce((s, p) => s + p.total_hours, 0);
  const missingCode = ticked.filter(p => p.total_hours && !p.smartly_employee_code);

  const saveCode = async (p, code) => {
    if ((p.smartly_employee_code || '') === code.trim()) return;
    try {
      const { data } = await api.put(`/payroll/code/${p.user_id}`, { code });
      setPeople(list => list.map(x => (x.user_id === p.user_id ? { ...x, smartly_employee_code: data.smartly_employee_code } : x)));
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save that code');
    }
  };

  const exportFile = async () => {
    setBusy(true); setError('');
    try {
      const { data } = await api.get('/payroll/smartly.csv', {
        params: { from, to, users: ticked.map(p => p.user_id).join(',') },
        responseType: 'blob',
      });
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url; a.download = `smartly-timesheets-${from}-to-${to}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      // Revoked a moment later: straight away, some browsers drop the download.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      let message = 'Could not make the file';
      try { message = JSON.parse(await err.response.data.text()).error || message; } catch { /* keep the plain message */ }
      setError(message);
    } finally { setBusy(false); }
  };

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.pageTitle}>Payroll</h1>
          <p className={styles.pageSubtitle}>Hours for the week, and the file for Smartly Payroll</p>
        </div>
        <div className={`${styles.headerActions} ${own.noPrint}`}>
          <Link to={`/timesheets`} className={styles.btnSecondary} style={{ textDecoration: 'none' }}>← Timesheets</Link>
          {user.role === 'admin' && (
            <Link to={`/timesheets/pay-summary?week=${from}`} className={styles.btnSecondary} style={{ textDecoration: 'none' }}>Pay summary</Link>
          )}
          <button className={styles.btnSecondary} onClick={() => window.print()}>Print</button>
          <button className={styles.btnPrimary} onClick={exportFile}
            disabled={busy || !ticked.length || missingCode.length > 0}
            title={missingCode.length ? 'Everyone ticked needs a Smartly code first' : ''}>
            {busy ? 'Making the file…' : '⬇ Export to Smartly'}
          </button>
        </div>
      </div>

      <div className={`${styles.weekNav} ${own.noPrint}`}>
        <button className={styles.weekBtn} onClick={() => setParams({ week: addDays(from, -7) })}>‹</button>
        <span className={styles.weekLabel}>{label(from)}</span>
        <button className={styles.weekBtn} onClick={() => setParams({ week: addDays(from, 7) })}>›</button>
        <button className={styles.todayBtn} onClick={() => setParams({})}>This week</button>
      </div>

      {error && <div className={own.error}>{error}</div>}
      {missingCode.length > 0 && (
        <div className={own.error}>
          No Smartly code yet for {missingCode.map(p => p.name).join(', ')}. Type it in, or untick them.
        </div>
      )}

      {loading ? <p className={own.dim}>Adding up the hours…</p> : (
        <div className={own.tableWrap}>
          <table className={own.table}>
            <thead>
              <tr>
                <th className={own.noPrint} />
                <th>Staff</th>
                <th>Smartly code</th>
                {days.map(d => (
                  <th key={d} className={own.num}>
                    {day(d).toLocaleDateString('en-NZ', { weekday: 'short' })} {day(d).getDate()}
                  </th>
                ))}
                <th className={own.num}>Days</th>
                <th className={own.num}>Total hours</th>
              </tr>
            </thead>
            <tbody>
              {ticked.length === 0 && (
                <tr><td colSpan={days.length + 5} className={own.dim}>Nobody ticked for this week.</td></tr>
              )}
              {ticked.map(p => (
                <tr key={p.user_id}>
                  <td className={own.noPrint}>
                    <input type="checkbox" className={own.check} checked aria-label={`Leave ${p.name} out`}
                      onChange={() => setTick(p.user_id, false)} />
                  </td>
                  <td>{p.name}</td>
                  <td>
                    <input className={`${own.code} ${p.total_hours && !p.smartly_employee_code ? own.codeMissing : ''}`}
                      defaultValue={p.smartly_employee_code || ''} placeholder="Code" maxLength={5}
                      aria-label={`Smartly code for ${p.name}`}
                      onBlur={e => saveCode(p, e.target.value)} />
                  </td>
                  {days.map(d => <td key={d} className={`${own.num} ${p.days[d] ? '' : own.dim}`}>{fmt(p.days[d])}</td>)}
                  <td className={own.num}>{p.days_worked}</td>
                  <td className={own.num}><strong>{p.total_hours.toFixed(2)}</strong></td>
                </tr>
              ))}
            </tbody>
            {ticked.length > 0 && (
              <tfoot>
                <tr className={own.totalRow}>
                  <td className={own.noPrint} />
                  <td>Total ({ticked.length} staff)</td>
                  <td />
                  {days.map(d => <td key={d} className={own.num}>{fmt(dayTotal(d))}</td>)}
                  <td />
                  <td className={own.num}>{grand.toFixed(2)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      {leftOut.length > 0 && (
        <div className={`${own.left} ${own.noPrint}`}>
          <h2>Left out of this export</h2>
          {leftOut.map(p => (
            <label key={p.user_id} className={own.leftRow}>
              <input type="checkbox" className={own.check} checked={false} onChange={() => setTick(p.user_id, true)} />
              <span>{p.name}</span>
              <span className={own.dim}>{p.total_hours ? `${p.total_hours.toFixed(2)} h` : 'no hours'}</span>
            </label>
          ))}
        </div>
      )}

      <p className={`${own.note} ${own.noPrint}`}>
        The file has one line per ticked person, with all their hours as ordinary time (pay rate 1) and
        the days they worked. Overtime, allowances and leave are added in Smartly. In Smartly: Pay run
        options › Timesheet import, choose this file, and check the rows it lists before processing.
      </p>
    </div>
  );
}
