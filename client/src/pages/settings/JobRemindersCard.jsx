import { useEffect, useState } from 'react';
import api from '../../lib/api';
import styles from './Settings.module.css';

// Day-before reminder emails to customers (server: services/jobReminders.js).
export default function JobRemindersCard() {
  const [enabled, setEnabled] = useState(null);
  const [signAs, setSignAs] = useState('team');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/settings/job-reminders')
      .then(r => { setEnabled(r.data.enabled === true); setSignAs(r.data.sign_as === 'claudia' ? 'claudia' : 'team'); })
      .catch(() => setError('Could not load the reminder setting.'));
  }, []);

  async function save(change) {
    setSaving(true); setError('');
    try {
      const { data } = await api.put('/settings/job-reminders', change);
      setEnabled(data.enabled === true);
      setSignAs(data.sign_as === 'claudia' ? 'claudia' : 'team');
    } catch {
      setError('Could not save. Please try again.');
    } finally { setSaving(false); }
  }

  return (
    <div className={styles.card} style={{ marginTop: 20 }}>
      <div className={styles.cardHeader}><h2>Customer reminders</h2></div>
      <div className={styles.cardBody}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600 }}>
          <input type="checkbox" checked={enabled === true} disabled={enabled === null || saving}
            onChange={e => save({ enabled: e.target.checked })} style={{ width: 'auto' }} />
          Email customers a reminder the day before a booked job
        </label>
        <p style={{ marginTop: 10, fontSize: 13, color: '#64748b', lineHeight: 1.5 }}>
          Goes out from 12 noon the day before the first day of a job, for operations bookings in
          the diary (not sales appointments), with the earliest start time that day. A job booked
          later that day for tomorrow gets it straight away. Not sent before the later days of a job
          that runs several days; for a return visit after a break, send one from the job&rsquo;s
          Reminder emails box (that works even while this is off). Not sent
          when the job is complete, invoiced or cancelled, when the customer has no email address, or
          when the customer is ticked &ldquo;No reminder emails&rdquo;. Replies go to the office.
          Claudia words what the visit is for from the job&rsquo;s type and description
          (&ldquo;starting on your new fence&rdquo;, &ldquo;mowing your lawns&rdquo;); if she
          can&rsquo;t, a plain wording from the job type is used.
        </p>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, fontSize: 13 }}>
          Signed by
          <select value={signAs} disabled={enabled === null || saving}
            onChange={e => save({ sign_as: e.target.value })} style={{ width: 'auto' }}>
            <option value="team">The Dekker Group team</option>
            <option value="claudia">Claudia, on behalf of the Dekker Group team</option>
          </select>
        </label>
        <div style={{ marginTop: 12, padding: 14, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 13, lineHeight: 1.6 }}>
          <div style={{ color: '#64748b', marginBottom: 6 }}>Subject: Reminder: we&rsquo;re starting on your new fence tomorrow at 9:00am</div>
          Hi Jim,<br /><br />
          Just a reminder that we&rsquo;re starting on your new fence <strong>tomorrow, Thursday,
          24 December, from 9:00am</strong>, at 12 Example Street.<br /><br />
          If that no longer suits, just reply to this email or call us on (office number).<br /><br />
          Thanks,<br />{signAs === 'claudia' ? <>Claudia<br />on behalf of the Dekker Group team</> : 'The Dekker Group team'}
        </div>
        {error && <div className={styles.errorMsg} style={{ marginTop: 12 }}>{error}</div>}
      </div>
    </div>
  );
}
