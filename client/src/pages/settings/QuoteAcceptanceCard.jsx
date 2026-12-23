import { useEffect, useState } from 'react';
import api from '../../lib/api';
import styles from './Settings.module.css';

// When a customer accepts a quote online (server: services/quoteAcceptance.js).
// Both off until switched on here, so nothing goes to a customer before then.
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
    ['deposit_percent', 'deposit_due_days', 'lead_days', 'window_days', 'crew_per_job', 'hours_per_day']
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
      <div className={styles.cardHeader}><h2>When a quote is accepted</h2></div>
      <div className={styles.cardBody}>
        <p style={{ ...hint, marginTop: 0 }}>
          What happens straight away when a customer accepts a quote online. Both are off until you switch
          them on. When both are on, the customer gets one email: the deposit invoice, with the link to pick
          their date in it.
        </p>

        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600, marginTop: 14 }}>
          <input type="checkbox" checked={s?.deposit_enabled === true} disabled={!s || saving}
            onChange={e => save({ deposit_enabled: e.target.checked }, e.target.checked ? 'Deposit invoices on' : 'Deposit invoices off')}
            style={{ width: 'auto' }} />
          Email the customer a deposit invoice
        </label>
        <p style={hint}>
          An invoice for the deposit share of the quote, on the job, emailed with its PDF. The job&rsquo;s
          next invoice takes the deposit off. Set the percentage first.
        </p>
        {field('deposit_percent', 'Deposit', '% of the quote')}
        {field('deposit_due_days', 'Deposit due', 'days after it’s sent')}

        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600, marginTop: 20 }}>
          <input type="checkbox" checked={s?.booking_enabled === true} disabled={!s || saving}
            onChange={e => save({ booking_enabled: e.target.checked }, e.target.checked ? 'Booking link on' : 'Booking link off')}
            style={{ width: 'auto' }} />
          Send the customer a link to pick their installation date
        </label>
        <p style={hint}>
          They&rsquo;re offered the working days, after the lead time, when enough of the crew for that kind
          of job are free for the labour hours on the quote. Their pick books the crew into the diary.
          Who does which kind of job is set on each person in <strong>Users</strong> (&ldquo;Installs&rdquo;).
          Weekends and the business closures are never offered. A quote with no hourly labour lines is
          booked as one full day. Set the lead time first.
        </p>
        {field('lead_days', 'Lead time (first date offered)', 'days after they accept')}
        {field('window_days', 'Offer dates over', 'days after that')}
        {field('crew_per_job', 'Crew per job (most)', 'people')}
        {field('hours_per_day', 'Working day', 'hours')}

        {saved && <div style={{ marginTop: 12, color: '#166534', fontSize: 13 }}>{saved}</div>}
        {error && <div className={styles.errorMsg} style={{ marginTop: 12 }}>{error}</div>}
      </div>
    </div>
  );
}
