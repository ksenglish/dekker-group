import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import axios from 'axios';
import { s, longDate } from './publicStyles';

// A heat pump customer picks a day for their annual service, from the link in
// the 12-month reminder (server: services/aftercare.js). No sign-in.
export default function PublicServicePick() {
  const { token } = useParams();
  const [view, setView] = useState(null);
  const [notFound, setNotFound] = useState(false);
  const [pick, setPick] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    axios.get(`/api/public/service/${token}`).then(r => setView(r.data)).catch(() => setNotFound(true));
  }, [token]);

  async function send() {
    if (!pick) return;
    setBusy(true); setError('');
    try {
      const { data } = await axios.post(`/api/public/service/${token}`, { date: pick, note });
      setView(v => ({ ...v, status: 'picked', picked_date: data.picked_date, dates: [] }));
    } catch (err) {
      setError(err.response?.data?.error || 'Something went wrong. Please try again, or reply to our email.');
    } finally { setBusy(false); }
  }

  if (notFound) {
    return <div style={s.page}><div style={s.card}><h1 style={s.title}>This link is no longer active</h1>
      <p style={s.muted}>Please reply to our email or give us a call and we&rsquo;ll book your service.</p></div></div>;
  }
  if (!view) return <div style={s.page}><div style={s.card}><p style={s.muted}>Loading…</p></div></div>;

  const done = view.status === 'picked' || view.status === 'booked';
  return (
    <div style={s.page}>
      <div style={s.card}>
        <h1 style={s.title}>Your heat pump service</h1>
        {done ? (
          <div style={s.ok} role="status">
            {view.status === 'booked'
              ? 'Your service is booked. We look forward to seeing you.'
              : <>Thanks, {view.first_name}. We&rsquo;ve got <strong>{longDate(view.picked_date)}</strong> as your preferred day and we&rsquo;ll be in touch to confirm the time.</>}
          </div>
        ) : (
          <>
            <p style={s.muted}>
              Hi {view.first_name}, your heat pump is due for its annual service around {longDate(view.due_date)}.
              Pick the day that suits you best and we&rsquo;ll confirm the time.
            </p>
            <div style={s.grid} role="radiogroup" aria-label="Days available">
              {view.dates.map(d => (
                <button key={d} type="button" role="radio" aria-checked={pick === d}
                  style={s.date(pick === d)} onClick={() => setPick(d)}>{longDate(d)}</button>
              ))}
            </div>
            <label style={s.label} htmlFor="svc-note">Anything we should know? (optional)</label>
            <textarea id="svc-note" rows={3} style={s.input} value={note} maxLength={1000}
              placeholder="Mornings suit best, the side gate code is…" onChange={e => setNote(e.target.value)} />
            {error && <div style={s.err} role="alert">{error}</div>}
            <button type="button" style={{ ...s.btn, opacity: pick && !busy ? 1 : 0.5 }} disabled={!pick || busy} onClick={send}>
              {busy ? 'Sending…' : pick ? `Choose ${longDate(pick)}` : 'Pick a day above'}
            </button>
            <p style={{ ...s.muted, marginTop: 14 }}>None of these suit? Just reply to our email and we&rsquo;ll find another day.</p>
          </>
        )}
      </div>
    </div>
  );
}
