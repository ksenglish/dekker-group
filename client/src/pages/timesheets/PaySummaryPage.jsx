import { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { toLocalDateStr } from '../../lib/date';
import styles from './Timesheets.module.css';
import own from './Payroll.module.css';

// The week's pay on one page, for approving it: each person's total hours,
// their pay rate, and hours x rate, with a grand total. It is the sheet Fe
// has been preparing for Kyle by hand. Viewing only: the Smartly file is made
// on the Payroll page, as before.
//
// Admin only, since it shows pay rates. Each person's rate is set in their
// user setup (Users › edit › Pay Rate) and read from there. Who is in follows the Payroll page's ticks (same computer), so
// contractors left out of the Smartly export are left out here too.

const TICKS_KEY = 'dekker.payroll.ticked';
const day = s => new Date(`${s}T00:00:00`);
const addDays = (s, n) => { const d = day(s); d.setDate(d.getDate() + n); return toLocalDateStr(d); };
function mondayOf(s) {
  const d = s ? day(s) : new Date();
  const dow = d.getDay();
  d.setDate(d.getDate() - (dow === 0 ? 6 : dow - 1));
  return toLocalDateStr(d);
}
const label = from => {
  const opts = { day: 'numeric', month: 'long' };
  return `${day(from).toLocaleDateString('en-NZ', opts)} – ${day(addDays(from, 6)).toLocaleDateString('en-NZ', { ...opts, year: 'numeric' })}`;
};
const money = n => n.toLocaleString('en-NZ', { style: 'currency', currency: 'NZD' });

function readTicks() {
  try { return JSON.parse(localStorage.getItem(TICKS_KEY)) || {}; } catch { return {}; }
}

export default function PaySummaryPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const from = mondayOf(params.get('week'));
  const to = addDays(from, 6);

  const [people, setPeople] = useState([]);
  const [ticks, setTicks] = useState(readTicks);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const isAdmin = user?.role === 'admin';

  useEffect(() => {
    if (!isAdmin) return undefined;
    let gone = false;
    setLoading(true); setError('');
    api.get('/payroll/pay-summary', { params: { from, to } })
      .then(r => { if (!gone) setPeople(r.data); })
      .catch(err => { if (!gone) setError(err.response?.data?.error || 'Could not load the pay summary'); })
      .finally(() => { if (!gone) setLoading(false); });
    return () => { gone = true; };
  }, [from, to, isAdmin]);

  if (!isAdmin) {
    return <div className={styles.page}><h1 className={styles.pageTitle}>Pay summary</h1><p>This is for admin accounts.</p></div>;
  }

  // Same rule as the Payroll page: anyone with a Smartly code starts ticked.
  const isTicked = p => (p.user_id in ticks ? ticks[p.user_id] : !!p.smartly_employee_code);
  const setTick = (id, on) => setTicks(t => {
    const next = { ...t, [id]: on };
    localStorage.setItem(TICKS_KEY, JSON.stringify(next));
    return next;
  });
  const shown = people.filter(isTicked);
  const leftOut = people.filter(p => !isTicked(p));
  const totalHours = shown.reduce((s, p) => s + p.total_hours, 0);
  const totalPay = shown.reduce((s, p) => s + (p.amount || 0), 0);
  const noRate = shown.filter(p => p.total_hours > 0 && p.pay_rate == null);

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.pageTitle}>Pay summary</h1>
          <p className={styles.pageSubtitle}>Hours, pay rate and amount due for the week, for approving pays</p>
        </div>
        <div className={`${styles.headerActions} ${own.noPrint}`}>
          <Link to={`/timesheets/payroll?week=${from}`} className={styles.btnSecondary} style={{ textDecoration: 'none' }}>Payroll / Smartly</Link>
          <button className={styles.btnSecondary} onClick={() => window.print()}>Print</button>
        </div>
      </div>

      <div className={`${styles.weekNav} ${own.noPrint}`}>
        <button className={styles.weekBtn} aria-label="Previous week" onClick={() => setParams({ week: addDays(from, -7) })}>‹</button>
        <span className={styles.weekLabel}>{label(from)}</span>
        <button className={styles.weekBtn} aria-label="Next week" onClick={() => setParams({ week: addDays(from, 7) })}>›</button>
        <button className={styles.todayBtn} onClick={() => setParams({})}>This week</button>
      </div>
      <p className={own.printOnly}><strong>Week:</strong> {label(from)}</p>

      {error && <div className={own.error}>{error}</div>}
      {noRate.length > 0 && (
        <div className={own.error}>
          No pay rate yet for {noRate.map(p => p.name).join(', ')}, so they aren&apos;t in the total. Add it in Users (edit the person › Hourly Pay Rate).
        </div>
      )}

      {loading ? <p className={own.dim}>Adding up the week…</p> : (
        <div className={own.tableWrap}>
          <table className={own.table}>
            <thead>
              <tr>
                <th className={own.noPrint} />
                <th>Staff</th>
                <th className={own.num}>Total hours</th>
                <th className={own.num}>Pay rate ($/h)</th>
                <th className={own.num}>Amount due</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr><td colSpan={5} className={own.dim}>Nobody with hours this week.</td></tr>
              )}
              {shown.map(p => (
                <tr key={p.user_id}>
                  <td className={own.noPrint}>
                    <input type="checkbox" className={own.check} checked aria-label={`Leave ${p.name} out`}
                      onChange={() => setTick(p.user_id, false)} />
                  </td>
                  <td>{p.name}</td>
                  <td className={own.num}>{p.total_hours.toFixed(2)}</td>
                  <td className={own.num}>
                    {p.pay_rate == null
                      ? <Link to="/users" className={own.missing}>Not set</Link>
                      : money(p.pay_rate)}
                  </td>
                  <td className={own.num}><strong>{p.amount == null ? '–' : money(p.amount)}</strong></td>
                </tr>
              ))}
            </tbody>
            {shown.length > 0 && (
              <tfoot>
                <tr className={own.totalRow}>
                  <td className={own.noPrint} />
                  <td>Total ({shown.length} staff)</td>
                  <td className={own.num}>{totalHours.toFixed(2)}</td>
                  <td />
                  <td className={own.num}>{money(totalPay)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      {leftOut.length > 0 && (
        <div className={`${own.left} ${own.noPrint}`}>
          <h2>Left out (contractors and others unticked)</h2>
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
        Amount due is total hours × pay rate, before tax, all at the ordinary rate: overtime, allowances
        and leave aren&apos;t included. Hours come from Timesheets. Who is in follows the ticks on the
        Payroll page. Pay rates are set in Users (edit the person › Hourly Pay Rate) and only admins can see them.
      </p>
    </div>
  );
}
