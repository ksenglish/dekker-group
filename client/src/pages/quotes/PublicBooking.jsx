import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import axios from 'axios';

// The customer picks their installation date, from the link sent when they
// accepted their quote (server: services/quoteAcceptance.js). No sign-in.

const s = {
  page: { minHeight: '100vh', background: '#f8fafc', padding: '32px 12px', fontFamily: 'Inter, system-ui, sans-serif', color: '#0f172a' },
  card: { maxWidth: 620, margin: '0 auto', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '28px' },
  title: { fontSize: 24, fontWeight: 800, margin: '0 0 6px' },
  muted: { color: '#64748b', fontSize: 14, lineHeight: 1.5 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10, marginTop: 18 },
  date: sel => ({
    padding: '12px 14px', borderRadius: 8, cursor: 'pointer', textAlign: 'left', fontSize: 15,
    border: sel ? '2px solid #0f172a' : '1px solid #cbd5e1', background: sel ? '#f1f5f9' : '#fff', fontWeight: sel ? 700 : 500,
  }),
  btn: { marginTop: 20, padding: '12px 20px', borderRadius: 6, background: '#0f172a', color: '#fff', border: 'none', fontWeight: 700, fontSize: 15, cursor: 'pointer' },
  ok: { marginTop: 8, padding: 16, background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, color: '#166534', fontSize: 15 },
  err: { marginTop: 14, padding: 12, background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, color: '#991b1b', fontSize: 14 },
};

export default function PublicBooking() {
  const { token } = useParams();
  const [view, setView] = useState(null);
  const [notFound, setNotFound] = useState(false);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = () => axios.get(`/api/quotes/booking/${token}`)
    .then(r => setView(r.data)).catch(() => setNotFound(true));
  useEffect(() => { load(); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  async function book() {
    if (!pick) return;
    setBusy(true); setError('');
    try {
      const { data } = await axios.post(`/api/quotes/booking/${token}`, { date: pick });
      setView(v => ({ ...v, ...data }));
    } catch (err) {
      setError(err.response?.data?.error || 'Something went wrong. Please try again, or call us.');
      setPick('');
      load();
    } finally { setBusy(false); }
  }

  if (notFound) return <div style={s.page}><div style={s.card}><h1 style={s.title}>Link not found</h1><p style={s.muted}>This booking link isn&rsquo;t valid. Please get in touch with us to book.</p></div></div>;
  if (!view) return <div style={s.page}><div style={s.card}><p style={s.muted}>Loading…</p></div></div>;

  return (
    <div style={s.page}>
      <div style={s.card}>
        <h1 style={s.title}>Pick your installation date</h1>
        <p style={s.muted}>{view.customer ? `Hi ${view.customer}, thanks` : 'Thanks'} for accepting quote {view.quote}.</p>

        {view.booked ? (
          <div style={s.ok}>
            <strong>You&rsquo;re booked in.</strong> We&rsquo;ll start on <strong>{view.booked_label}</strong>.
            We&rsquo;ll be in touch before then. If you need to change it, just reply to our email or give us a call.
          </div>
        ) : view.closed ? (
          <p style={{ ...s.muted, marginTop: 14 }}>Online booking isn&rsquo;t available right now. Please get in touch with us to book your date.</p>
        ) : view.dates.length === 0 ? (
          <p style={{ ...s.muted, marginTop: 14 }}>There are no dates we can offer online just now. Please get in touch with us and we&rsquo;ll find a date that suits.</p>
        ) : (
          <>
            <p style={{ ...s.muted, marginTop: 14 }}>
              Choose the day you&rsquo;d like us to start.{view.days > 1 ? ` The job takes about ${view.days} working days.` : ''}
            </p>
            <div style={s.grid}>
              {view.dates.map(d => (
                <button key={d.date} type="button" style={s.date(pick === d.date)} onClick={() => setPick(d.date)}>{d.label}</button>
              ))}
            </div>
            {error && <div style={s.err}>{error}</div>}
            <button type="button" style={{ ...s.btn, opacity: pick && !busy ? 1 : 0.5 }} disabled={!pick || busy} onClick={book}>
              {busy ? 'Booking…' : pick ? 'Book this date' : 'Choose a date'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
