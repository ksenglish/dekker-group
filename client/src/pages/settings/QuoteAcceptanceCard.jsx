import { useEffect, useState } from 'react';
import api from '../../lib/api';
import styles from './Settings.module.css';

// Deposits, the booking link and the final invoice (server:
// services/quoteAcceptance.js). Off for jobs unless switched on here, or on
// the job itself (its Invoices tab).
export default function QuoteAcceptanceCard() {
  const [s, setS] = useState(null);
  const [draft, setDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  useEffect(() => {
    api.get('/settings/quote-acceptance')
      .then(r => { setS(r.data); setDraft(asText(r.data)); })
      .catch(() => setError('Could not load these settings.'));
  }, []);

  const asText = d => Object.fromEntries(
    ['deposit_due_days', 'lead_days', 'window_days', 'crew_per_job', 'hours_per_day']
      .map(k => [k, d[k] == null ? '' : String(d[k])]));

  async function save(change, note = 'Saved') {
    setSaving(true); setError(''); setSaved('');
    try {
      const { data } = await api.put('/settings/quote-acceptance', change);
      setS(data); setDraft(asText(data)); setSaved(note);
      setTimeout(() => setSaved(''), 2500);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save. Please try again.');
    } finally { setSaving(false); }
  }

  const field = (key, label, suffix, width = 70) => (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginTop: 8 }}>
      <span style={{ minWidth: 200 }}>{label}</span>
      <input type="number" value={draft[key] ?? ''} disabled={!s || saving} style={{ width }}
        onChange={e => setDraft(d => ({ ...d, [key]: e.target.value }))}
        onBlur={() => { if (s && String(s[key] ?? '') !== draft[key]) save({ [key]: draft[key] }); }} />
      <span style={{ color: '#64748b' }}>{suffix}</span>
    </label>
  );
  const hint = { marginTop: 6, fontSize: 13, color: '#64748b', lineHeight: 1.5 };

  return (
    <div className={styles.card} style={{ marginTop: 20 }}>
      <div className={styles.cardHeader}><h2>Deposits, booking and final invoices</h2></div>
      <div className={styles.cardBody}>
        <p style={{ ...hint, marginTop: 0 }}>
          On a job where this is on: when the customer accepts its quote, a <strong>draft deposit invoice</strong> is
          made from the quote&rsquo;s lines at the job type&rsquo;s deposit % (Settings &rarr; Job Types), for you to check
          and send. When the job is marked complete, a <strong>draft final invoice</strong> is made from the job&rsquo;s
          lines, less the deposit if it has been paid. If the deposit shows unpaid, the final bills in full and says so,
          and approving it voids the unpaid deposit in Xero. Nothing is sent without you.
        </p>

        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600, marginTop: 14 }}>
          <input type="checkbox" checked={s?.default_on === true} disabled={!s || saving}
            onChange={e => save({ default_on: e.target.checked }, e.target.checked ? 'On for jobs by default' : 'Off for jobs by default')}
            style={{ width: 'auto' }} />
          On for jobs by default
        </label>
        <p style={hint}>
          Off: it only runs on jobs where you switch it on (the job&rsquo;s Invoices tab). On: it runs on every job
          unless switched off there.
        </p>
        {field('deposit_due_days', 'Deposit due', 'days after it’s made')}

        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600, marginTop: 20 }}>
          <input type="checkbox" checked={s?.booking_enabled === true} disabled={!s || saving}
            onChange={e => save({ booking_enabled: e.target.checked }, e.target.checked ? 'Booking link on' : 'Booking link off')}
            style={{ width: 'auto' }} />
          Put a link to pick their installation date in the deposit invoice&rsquo;s email
        </label>
        <p style={hint}>
          They&rsquo;re offered the working days, after the lead time, when enough of the crew for that kind
          of job are free. How long the job takes comes from the on-site labour hours in the job&rsquo;s calculator
          (its proposal), or failing that the quote&rsquo;s hourly lines; with neither, it&rsquo;s booked as one day.
          Their pick books the crew into the diary. Who does which kind of job is set on each person in
          <strong> Users</strong> (&ldquo;Installs&rdquo;). Weekends and the business closures are never offered.
        </p>
        {field('lead_days', 'Lead time (first date offered)', 'working days after they accept')}
        {field('window_days', 'Offer dates over', 'days after that')}
        {field('crew_per_job', 'Crew per job (default)', 'people; change it on a job for 3 or 4')}
        {field('hours_per_day', 'Working day', 'hours')}

        {saved && <div style={{ marginTop: 12, color: '#166534', fontSize: 13 }}>{saved}</div>}
        {error && <div className={styles.errorMsg} style={{ marginTop: 12 }}>{error}</div>}
      </div>
    </div>
  );
}
