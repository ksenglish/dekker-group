import { useCallback, useEffect, useState } from 'react';
import api from '../../lib/api';
import { overlayClose } from '../../lib/overlayClose';

// Two items for the job's summary panel (Kyle, 26/12/2026), office and admin:
//
// - "Scheduled date confirmed": when the customer pencilled in a date online,
//   red with the date and "still needs to be confirmed" until the office ticks
//   Called or emails the booking confirmation (start date and time, from its
//   template in Settings › Email Templates); then green.
//   (server: services/bookingConfirm.js)
// - "Day-before reminder": the next visit day's reminder, which goes by itself
//   before the first day; for any other day (a return after a break) the
//   office picks the day and it goes the day before.
//   (server: services/jobReminders.js)

const red = '#dc2626';
const green = '#16a34a';
const muted = { fontSize: 12, color: '#64748b', marginTop: 3 };
const small = { fontSize: 12, padding: '4px 10px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' };

export default function JobScheduleChecks({ jobId, styles }) {
  const [booking, setBooking] = useState(undefined);
  const [rem, setRem] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState('');
  const [pickDay, setPickDay] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const load = useCallback(() => {
    api.get(`/settings/booking-confirm/job/${jobId}`).then(r => setBooking(r.data)).catch(() => setBooking(null));
    api.get(`/settings/job-reminders/job/${jobId}`).then(r => setRem(r.data)).catch(() => setRem(null));
  }, [jobId]);
  useEffect(() => { load(); }, [load]);

  async function called() {
    setErr('');
    try { setBooking((await api.post(`/settings/booking-confirm/job/${jobId}/called`)).data); }
    catch (e) { setErr(e.response?.data?.error || 'Could not save that'); }
  }

  async function requestReminder() {
    if (!pickDay) return;
    setBusy(true); setErr(''); setNote('');
    try {
      const { data } = await api.post(`/settings/job-reminders/job/${jobId}`, { date: pickDay });
      setRem(data);
      const day = data.days.find(d => d.date === pickDay);
      setNote(data.sent_now ? `Sent now for ${day?.label}.` : `Will go from 12 noon the day before ${day?.label}.`);
      setPickDay('');
    } catch (e) { setErr(e.response?.data?.error || 'Could not set that reminder'); }
    finally { setBusy(false); }
  }

  const next = rem?.days?.[0];
  const firstAuto = rem?.days?.find(d => d.automatic);
  const otherDays = (rem?.days || []).filter(d => !d.automatic && !d.requested && d.status !== 'sent');

  return (
    <>
      {booking && (
        <div className={styles.summaryItem} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <span>Scheduled date confirmed</span>
            <strong style={{ color: booking.confirmed ? green : red, textAlign: 'right' }}>
              {booking.confirmed ? 'Confirmed' : 'Not confirmed'}
            </strong>
          </div>
          {booking.confirmed ? (
            <div style={muted}>
              {booking.method === 'emailed'
                ? `Confirmation emailed: start ${booking.start_label} at ${booking.start_time_label}`
                : `Pencilled in ${booking.booked_label}; confirmed by phone`}
              {booking.confirmed_by ? ` (${booking.confirmed_by})` : ''}
            </div>
          ) : (
            <>
              <div style={{ ...muted, color: red }}>Pencilled in {booking.booked_label}: still needs to be confirmed</div>
              <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                <button type="button" style={small} onClick={called}>✓ Called</button>
                {booking.has_email && <button type="button" style={small} onClick={() => setConfirming(true)}>✉ Email confirmation</button>}
              </div>
            </>
          )}
        </div>
      )}

      {rem && next && (
        <div className={styles.summaryItem} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <span>Day-before reminder</span>
            <strong style={{ color: firstAuto?.status === 'sent' || next.status === 'sent' ? green : '#0f172a', textAlign: 'right', fontWeight: 600 }}>
              {!rem.has_email ? 'No email address' : rem.opted_out ? 'Customer opted out'
                : next.status === 'sent' ? 'Sent' : (next.automatic || next.requested) ? 'Will send' : 'Not set'}
            </strong>
          </div>
          {rem.has_email && !rem.opted_out && (
            <>
              {(rem.days || []).filter(d => d.automatic || d.requested || d.status).slice(0, 3).map(d => (
                <div key={d.date} style={muted}>
                  {d.label}{d.time ? `, ${d.time}` : ''}: {d.status === 'sent' ? 'sent' : d.status === 'failed' ? 'failed to send' : 'goes from 12 noon the day before'}
                  {d.requested ? ' (asked for)' : d.automatic ? ' (first day)' : ''}
                </div>
              ))}
              {!rem.enabled && <div style={muted}>Automatic reminders are off in Settings; ones asked for here still go.</div>}
              {otherDays.length > 0 && (
                <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                  <select aria-label="Send a reminder for" value={pickDay} onChange={e => setPickDay(e.target.value)}
                    style={{ fontSize: 12, padding: '4px 6px', borderRadius: 6, border: '1px solid #cbd5e1', maxWidth: 190 }}>
                    <option value="">Send a reminder for…</option>
                    {otherDays.map(d => <option key={d.date} value={d.date}>{d.label}</option>)}
                  </select>
                  <button type="button" style={small} disabled={!pickDay || busy} onClick={requestReminder}>{busy ? '…' : 'Set'}</button>
                </div>
              )}
              {note && <div style={{ ...muted, color: green }}>{note}</div>}
            </>
          )}
        </div>
      )}

      {err && <div className={styles.summaryItem}><span style={{ color: red, fontSize: 12 }}>{err}</span></div>}

      {confirming && (
        <ConfirmEmail jobId={jobId} onClose={() => setConfirming(false)}
          onSent={b => { setBooking(b); setConfirming(false); }} />
      )}
    </>
  );
}

const field = { padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 14, width: '100%', boxSizing: 'border-box' };

function ConfirmEmail({ jobId, onClose, onSent }) {
  const [d, setD] = useState(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [startDate, setStartDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const draft = useCallback(async (params = {}) => {
    try {
      const { data } = await api.get(`/settings/booking-confirm/job/${jobId}/draft`, { params });
      setD(data); setSubject(data.subject); setBody(data.body);
      setStartDate(data.start_date); setStartTime(data.start_time);
    } catch (e) { setErr(e.response?.data?.error || 'Could not load the email'); }
  }, [jobId]);
  useEffect(() => { draft(); }, [draft]);

  async function send(e) {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      const { data } = await api.post(`/settings/booking-confirm/job/${jobId}/send`, { subject, body, start_date: startDate, start_time: startTime });
      onSent(data);
    } catch (e2) { setErr(e2.response?.data?.error || 'Could not send it'); setBusy(false); }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      {...overlayClose(onClose)}>
      <form onSubmit={send} role="dialog" aria-label="Booking confirmation"
        style={{ background: '#fff', borderRadius: 10, padding: 24, width: 560, maxWidth: '96vw', maxHeight: '92vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h3 style={{ margin: 0, fontSize: 17 }}>Booking confirmation</h3>
        {err && <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: red, padding: '8px 12px', borderRadius: 6, fontSize: 13 }}>{err}</div>}
        {!d ? <p style={{ color: '#64748b' }}>Loading…</p> : (
          <>
            <div style={{ fontSize: 13, color: '#475569' }}>To: {d.to}</div>
            <div style={{ display: 'flex', gap: 10 }}>
              <label style={{ flex: 1, fontSize: 13, fontWeight: 500 }}>Start date
                <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} required style={field}
                  onBlur={() => startDate && draft({ start_date: startDate, start_time: startTime })} />
              </label>
              <label style={{ flex: 1, fontSize: 13, fontWeight: 500 }}>Start time
                <input type="time" value={startTime} onChange={e => setStartTime(e.target.value)} required style={field}
                  onBlur={() => startTime && draft({ start_date: startDate, start_time: startTime })} />
              </label>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: '#64748b' }}>Changing the date or time refills the message from the template. Moving the job&rsquo;s bookings is still done in the Schedule.</p>
            <label style={{ fontSize: 13, fontWeight: 500 }}>Subject
              <input value={subject} onChange={e => setSubject(e.target.value)} required style={field} />
            </label>
            <label style={{ fontSize: 13, fontWeight: 500 }}>Message
              <textarea rows={10} value={body} onChange={e => setBody(e.target.value)} required style={{ ...field, fontFamily: 'inherit', resize: 'vertical' }} />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={onClose} style={{ ...small, fontSize: 14, padding: '8px 14px' }}>Cancel</button>
              <button type="submit" disabled={busy} style={{ ...small, fontSize: 14, padding: '8px 14px', background: '#0f172a', color: '#fff', border: 0 }}>
                {busy ? 'Sending…' : 'Send confirmation'}
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
