import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import axios from 'axios';
import { s } from './publicStyles';

// Someone following a customer's referral link (server: services/aftercare.js).
// What they send lands in New Leads as "Referral from (customer)".
export default function PublicReferral() {
  const { code } = useParams();
  const [by, setBy] = useState(null);
  const [notFound, setNotFound] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', phone: '', address: '', service: '', message: '' });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    axios.get(`/api/public/refer/${code}`).then(r => setBy(r.data.referred_by || 'a friend')).catch(() => setNotFound(true));
  }, [code]);

  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }));
  async function send(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await axios.post(`/api/public/refer/${code}`, form);
      setDone(true);
    } catch (err) {
      setError(err.response?.data?.error || 'Something went wrong. Please try again.');
    } finally { setBusy(false); }
  }

  if (notFound) {
    return <div style={s.page}><div style={s.card}><h1 style={s.title}>This link isn&rsquo;t valid</h1>
      <p style={s.muted}>Please check the link you were sent, or get in touch with Dekker Group directly.</p></div></div>;
  }
  if (by === null) return <div style={s.page}><div style={s.card}><p style={s.muted}>Loading…</p></div></div>;

  return (
    <div style={s.page}>
      <div style={s.card}>
        <h1 style={s.title}>{by} sent you our way</h1>
        {done ? (
          <div style={s.ok} role="status">Thanks, {form.name.split(' ')[0]}. We&rsquo;ve got your details and we&rsquo;ll be in touch soon.</div>
        ) : (
          <form onSubmit={send}>
            <p style={s.muted}>
              Dekker Group does heat pumps, ventilation, electrical, decking and fencing. Leave your details and
              we&rsquo;ll get in touch to talk about what you need.
            </p>
            <label style={s.label} htmlFor="r-name">Your name</label>
            <input id="r-name" style={s.input} value={form.name} onChange={set('name')} required maxLength={200} autoComplete="name" />
            <label style={s.label} htmlFor="r-email">Email</label>
            <input id="r-email" type="email" style={s.input} value={form.email} onChange={set('email')} maxLength={200} autoComplete="email" />
            <label style={s.label} htmlFor="r-phone">Phone</label>
            <input id="r-phone" type="tel" style={s.input} value={form.phone} onChange={set('phone')} maxLength={50} autoComplete="tel" />
            <label style={s.label} htmlFor="r-address">Address (optional)</label>
            <input id="r-address" style={s.input} value={form.address} onChange={set('address')} maxLength={500} autoComplete="street-address" />
            <label style={s.label} htmlFor="r-service">What do you need a hand with?</label>
            <select id="r-service" style={s.input} value={form.service} onChange={set('service')}>
              <option value="">Choose one</option>
              {['Heat pump', 'Ventilation', 'Electrical', 'Decking', 'Fencing', 'Something else'].map(o => <option key={o}>{o}</option>)}
            </select>
            <label style={s.label} htmlFor="r-msg">Anything else? (optional)</label>
            <textarea id="r-msg" rows={3} style={s.input} value={form.message} onChange={set('message')} maxLength={2000} />
            {error && <div style={s.err} role="alert">{error}</div>}
            <button type="submit" style={{ ...s.btn, opacity: busy ? 0.5 : 1 }} disabled={busy}>{busy ? 'Sending…' : 'Send my details'}</button>
          </form>
        )}
      </div>
    </div>
  );
}
