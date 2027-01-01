import { useEffect, useState } from 'react';
import api from '../../lib/api';
import styles from './Settings.module.css';

// The follow-up and aftercare automations (server: services/automations.js).
// Kyle's rule: every email that goes to a customer automatically is off until
// it's turned on here, so it can be tried first. The ones that only reach the
// team start on.

const muted = { fontSize: 13, color: '#64748b', lineHeight: 1.5, margin: '4px 0 0 28px' };
const group = { padding: '14px 0', borderTop: '1px solid #e2e8f0' };
const h3 = { fontSize: 14, fontWeight: 700, margin: '0 0 8px' };
const tag = on => ({ display: 'inline-block', marginLeft: 8, padding: '1px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700,
  background: on ? '#dcfce7' : '#fef3c7', color: on ? '#166534' : '#92400e' });

const daysText = list => (list || []).join(', ');
const parseDays = text => String(text).split(/[^0-9]+/).filter(Boolean).map(Number);

function Toggle({ id, label, on, disabled, onChange, customer }) {
  return (
    <label htmlFor={id} style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600, fontSize: 14 }}>
      <input id={id} type="checkbox" checked={!!on} disabled={disabled} onChange={e => onChange(e.target.checked)} style={{ width: 'auto' }} />
      <span>{label}{customer && <span style={tag(on)}>{on ? 'Emails customers' : 'Off: customers get nothing'}</span>}</span>
    </label>
  );
}

export default function AutomationsCard() {
  const [s, setS] = useState(null);
  const [draft, setDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  useEffect(() => {
    api.get('/automations/settings').then(r => { setS(r.data); setDraft(textOf(r.data)); })
      .catch(() => setError('Could not load the automation settings.'));
  }, []);

  function textOf(v) {
    return {
      nudge_days: daysText(v.nudge_days), chase_days: daysText(v.chase_days),
      google_review_url: v.google_review_url || '', referral_offer: v.referral_offer || '',
      review_delay_days: String(v.review_delay_days), service_months: String(v.service_months),
      service_notice_days: String(v.service_notice_days),
    };
  }

  async function save(change, note = 'Saved') {
    setSaving(true); setError(''); setSaved('');
    try {
      const { data } = await api.put('/automations/settings', change);
      setS(data); setDraft(textOf(data)); setSaved(note);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save. Please try again.');
    } finally { setSaving(false); }
  }

  const field = (key, props = {}) => (
    <input value={draft[key] ?? ''} disabled={!s || saving} onChange={e => setDraft(d => ({ ...d, [key]: e.target.value }))}
      style={{ width: props.width || 90, marginLeft: 6 }} {...props} />
  );
  const saveText = () => save({
    nudge_days: parseDays(draft.nudge_days), chase_days: parseDays(draft.chase_days),
    google_review_url: draft.google_review_url.trim(), referral_offer: draft.referral_offer,
    review_delay_days: Number(draft.review_delay_days), service_months: Number(draft.service_months),
    service_notice_days: Number(draft.service_notice_days),
  });
  const off = !s || saving;

  return (
    <div className={styles.card} style={{ marginTop: 20 }}>
      <div className={styles.cardHeader}><h2>Automations</h2></div>
      <div className={styles.cardBody}>
        <p style={{ fontSize: 13, color: '#64748b', lineHeight: 1.5, marginTop: 0 }}>
          Follow-ups and aftercare. Anything that emails a customer by itself starts switched off, so you can
          try it first, apart from the quote reminder, which starts on for quotes sent from now. The rest only reach the team, and nothing in Follow-ups goes out until somebody presses Send or Publish.
        </p>

        <div style={group}>
          <h3 style={h3}>Quotes</h3>
          <Toggle id="au-view" label="Email the salesperson when a customer opens their quote" on={s?.quote_view_alert} disabled={off}
            onChange={v => save({ quote_view_alert: v })} />
          <p style={muted}>Once per quote, the first time the customer opens it, to whoever created it.</p>
          <div style={{ marginTop: 10 }} />
          <Toggle id="au-remind" customer label="Email the customer a reminder for quotes not accepted" on={s?.quote_reminders} disabled={off}
            onChange={v => save({ quote_reminders: v })} />
          <p style={muted}>
            A plain reminder with the link to their quote, so they can accept it online, at the days below, on weekdays 9am to 5pm.
            Stops once it&rsquo;s accepted or declined. Only for quotes sent after this was added; those get no office draft.
          </p>
          <div style={{ marginTop: 10 }} />
          <Toggle id="au-nudge" label="Draft a friendly nudge for quotes not accepted" on={s?.quote_nudge_drafts} disabled={off}
            onChange={v => save({ quote_nudge_drafts: v })} />
          <p style={muted}>
            After {field('nudge_days', { 'aria-label': 'Days after sending', width: 70 })} days (after it was sent).
            Claudia drafts it and it waits in Follow-ups › Quote nudges, with a to-do, for the office to read and send.
            For older quotes, and for every quote while the reminder above is off.
          </p>
        </div>

        <div style={group}>
          <h3 style={h3}>Unpaid invoices</h3>
          <Toggle id="au-chase" customer label="Email polite reminders on overdue invoices" on={s?.invoice_chaser} disabled={off}
            onChange={v => save({ invoice_chaser: v })} />
          <p style={muted}>
            At {field('chase_days', { 'aria-label': 'Days overdue', width: 90 })} days past the due date, on weekdays 9am to 5pm,
            with the online invoice and its Pay by card button when card payments are on. Not for drafts or paid invoices, or
            ones paused in Follow-ups › Cash. Replies go to the office.
          </p>
          <div style={{ marginTop: 10 }} />
          <Toggle id="au-cash" label="Email the office a cash summary every Monday at 7am" on={s?.weekly_cash_email} disabled={off}
            onChange={v => save({ weekly_cash_email: v })} />
          <p style={muted}>Deposits waiting, money owed by how overdue it is, and what falls due this week. Also in Follow-ups › Cash.</p>
        </div>

        <div style={group}>
          <h3 style={h3}>Reviews and referrals</h3>
          <Toggle id="au-review" customer label="Ask for a Google review once a job is complete and paid" on={s?.review_requests} disabled={off}
            onChange={v => save({ review_requests: v })} />
          <p style={muted}>
            Sent {field('review_delay_days', { 'aria-label': 'Days after paid', width: 50 })} days after the last invoice
            is paid, once per customer in six months, with their own referral link. Not sent to customers ticked
            &ldquo;No reminder emails&rdquo;. Only for jobs finished from now on.
          </p>
          <label style={{ ...muted, display: 'block' }}>Google review link
            {field('google_review_url', { placeholder: 'https://g.page/r/…/review', width: 320, 'aria-label': 'Google review link' })}
          </label>
          <label style={{ ...muted, display: 'block', marginTop: 8 }}>Referral offer, as the customer reads it
            <textarea value={draft.referral_offer ?? ''} disabled={off} rows={2} maxLength={600}
              onChange={e => setDraft(d => ({ ...d, referral_offer: e.target.value }))}
              style={{ display: 'block', width: '100%', marginTop: 4 }} aria-label="Referral offer" />
          </label>
          <p style={muted}>A friend who follows the link fills in a short form, and it lands in New Leads as &ldquo;Referral from (customer)&rdquo;.</p>
          <div style={{ marginTop: 10 }} />
          <Toggle id="au-gallery" label="Offer finished jobs' after photos for the website gallery" on={s?.gallery_candidates} disabled={off}
            onChange={v => save({ gallery_candidates: v })} />
          <p style={muted}>They wait in Follow-ups › Website gallery; nothing goes on the website until somebody publishes it.</p>
        </div>

        <div style={group}>
          <h3 style={h3}>Heat pump servicing</h3>
          <Toggle id="au-service" customer label="Email heat pump customers to pick a date for their annual service" on={s?.service_reminders} disabled={off}
            onChange={v => save({ service_reminders: v })} />
          <p style={muted}>
            Every heat pump install gets a service reminder {field('service_months', { 'aria-label': 'Months after install', width: 50 })} months
            after it&rsquo;s finished (listed in Follow-ups › Service plans whether this is on or not). The email goes
            {field('service_notice_days', { 'aria-label': 'Days before due', width: 50 })} days before, with a link to pick
            one of ten weekdays; their pick comes to the office as a to-do.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 10 }}>
          <button type="button" className={styles.btnPrimary} disabled={off} onClick={saveText}>Save days, links and wording</button>
          {saved && <span style={{ fontSize: 13, color: '#166534' }} role="status">{saved}</span>}
        </div>
        {error && <div className={styles.errorMsg} style={{ marginTop: 12 }} role="alert">{error}</div>}
      </div>
    </div>
  );
}
