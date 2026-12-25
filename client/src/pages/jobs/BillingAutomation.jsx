import { useEffect, useState } from 'react';
import api from '../../lib/api';
import styles from './Jobs.module.css';

// This job's switch for the draft deposit invoice, the booking link and the
// draft final invoice (server: services/quoteAcceptance.js). Follows the
// default in Settings › Integrations unless set here.
export default function BillingAutomation({ jobId }) {
  const [s, setS] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get(`/settings/quote-acceptance/job/${jobId}`).then(r => setS(r.data))
      .catch(() => setError('Could not load this job’s deposit setting.'));
  }, [jobId]);

  async function save(body) {
    setSaving(true); setError('');
    try { setS((await api.put(`/settings/quote-acceptance/job/${jobId}`, body)).data); }
    catch (err) { setError(err.response?.data?.error || 'Could not save.'); }
    finally { setSaving(false); }
  }

  if (!s && !error) return null;
  const current = s?.setting === true ? 'on' : s?.setting === false ? 'off' : 'default';
  return (
    <div className={styles.card} style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 14 }}>Deposit &amp; final invoice automation</strong>
        <select aria-label="Deposit and final invoice automation" value={current} disabled={!s || saving}
          onChange={e => save({ setting: e.target.value === 'on' ? true : e.target.value === 'off' ? false : null })}>
          <option value="default">Default ({s?.default_on ? 'on' : 'off'})</option>
          <option value="on">On for this job</option>
          <option value="off">Off for this job</option>
        </select>
        {s && <span style={{ fontSize: 13, color: s.on ? '#166534' : '#64748b' }}>{s.on ? 'On' : 'Off'}</span>}
        {s?.on && s.booking_enabled && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            Crew to book
            <select aria-label="Crew to book" value={s.crew_size ?? ''} disabled={saving}
              onChange={e => save({ crew_size: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">{s.calculator_crew ? `From the calculator (${s.calculator_crew})` : `Default (${s.crew_per_job})`}</option>
              {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n} {n === 1 ? 'person' : 'people'}</option>)}
            </select>
          </label>
        )}
      </div>
      {s?.on && (
        <p style={{ fontSize: 13, color: '#64748b', margin: '8px 0 0', lineHeight: 1.5 }}>
          {s.deposit_percent
            ? <>When the quote is accepted, a draft deposit invoice for {s.deposit_percent}% is made for you to check and send{s.booking_enabled ? ', with a link for the customer to pick their installation date' : ''}. </>
            : <>No deposit % is set for {s.job_type || 'this job type'} (Settings &rarr; Job Types), so no deposit invoice is made. </>}
          When the job is marked complete, a draft final invoice is made from its line items, less the deposit if it&rsquo;s been paid.
        </p>
      )}
      {error && <div style={{ color: '#dc2626', fontSize: 13, marginTop: 6 }}>{error}</div>}
    </div>
  );
}
