// Build your own fence, online (Kyle, 28/12/2026): the Fence calculator the
// sales team uses on site, for customers on the website. Measure (typed,
// drawn, or on the satellite map), pick the style and options, see the drawing
// and the price, then email it to yourself or book a pre-inspection.
//
// No sign-in. Switched on, and its prices shown or not, in Settings ›
// Integrations. A booking comes in as a New Lead with the drawing.
//
// trial (Kyle, 28/12/2026): the same page for staff, signed in, from the
// Sales Presenter, whether or not it is switched on for the public, so it can
// be tried first. What it sends is marked as a trial.
import { createContext, useContext, useEffect, useState } from 'react';
import axios from 'axios';
import api from '../../lib/api';
import PalingFenceWizard from '../presenter/PalingFenceWizard';
import { svgToPng } from '../presenter/fenceDrawing';

const API = '/api/public/fence';
const Send = createContext(null);
const money = cents => (cents / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function PublicFenceBuilder({ trial = false, embedded = false, jobId = null, onPick = null, onQuantityChange = null }) {
  const [config, setConfig] = useState(null);
  const [err, setErr] = useState('');
  const get = path => (trial ? api.get(`/fence-calculator/trial/${path}`) : axios.get(`${API}/${path}`));
  const post = (path, body) => (trial ? api.post(`/fence-calculator/trial/${path}`, body) : axios.post(`${API}/${path}`, body));
  useEffect(() => {
    if (!embedded) document.title = 'Build your fence · Dekker Group';
    get('config').then(r => setConfig(r.data))
      .catch(e => setErr(e.response?.status === 404
        ? 'The online fence builder isn\u2019t available right now. Please get in touch and we\u2019ll quote it for you.'
        : 'Something went wrong loading the fence builder. Please try again shortly.'));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Send.Provider value={post}>
    <div style={{ minHeight: embedded ? 0 : '100vh', background: '#f8fafc' }}>
      {trial && (
        <div role="note" style={{ padding: '10px 18px', background: '#fef3c7', borderBottom: '1px solid #fcd34d', color: '#78350f', fontSize: 14 }}>
          <strong>{embedded ? 'Build Your Fence:' : 'Trial, staff only.'}</strong> This is what customers will see online{jobId ? ', with this job\u2019s quote buttons at the end' : ''}.{' '}
          {config && (config.publicOn
            ? 'It is switched ON for the public at /build-your-fence.'
            : 'It is switched off for the public, so only signed-in staff can open it.')}{' '}
          Emails and bookings really go out, marked [Trial], and a booking makes a New Lead marked as a trial.
          Use your own email address.
        </div>
      )}
      <header style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '12px 18px', background: '#fff', borderBottom: '1px solid #e2e8f0' }}>
        {config?.logo ? <img src={config.logo} alt="Dekker Group" style={{ height: 38 }} /> : <strong style={{ fontSize: 18 }}>Dekker Group</strong>}
        <span style={{ fontSize: 16, fontWeight: 600, color: '#0f172a' }}>Build your fence</span>
      </header>
      {err && <p style={{ maxWidth: 640, margin: '40px auto', padding: '0 18px', fontSize: 16 }}>{err}</p>}
      {!err && !config && <p style={{ textAlign: 'center', marginTop: 60, color: '#64748b' }}>Loading…</p>}
      {config && (
        <PalingFenceWizard publicConfig={config} PublicFinish={Finish}
          inHouse={trial && !!jobId} jobId={jobId} onPick={onPick} onQuantityChange={onQuantityChange} />
      )}
    </div>
    </Send.Provider>
  );
}

const field = { width: '100%', boxSizing: 'border-box', padding: '11px 12px', fontSize: 15, border: '1.5px solid #cbd5e1', borderRadius: 9 };
const go = { padding: '12px 22px', fontSize: 15, fontWeight: 650, color: '#fff', background: '#2563eb', border: 'none', borderRadius: 10, cursor: 'pointer' };
const ghost = { ...go, color: '#1e293b', background: '#fff', border: '1.5px solid #cbd5e1' };

/** The end of the questions online: the fence, then email it or book. */
function Finish({ title, totalIncGst, rows, drawingSvg, picks, siteAddress }) {
  const [mode, setMode] = useState('');
  const [f, setF] = useState({ name: '', email: '', phone: '', address: siteAddress || '', preferredTime: '', website: '' });
  const [state, setState] = useState('');
  const post = useContext(Send);
  const set = k => e => { setF(x => ({ ...x, [k]: e.target.value })); setState(''); };
  useEffect(() => { if (siteAddress) setF(x => (x.address ? x : { ...x, address: siteAddress })); }, [siteAddress]);

  async function send(kind) {
    setState('sending');
    try {
      const drawing = drawingSvg ? await svgToPng(drawingSvg, 1600).catch(() => null) : null;
      const estimate = { title, totalIncGst, rows: rows.map(r => ({ label: r.label, value: String(r.value) })), picks };
      await post(kind === 'book' ? 'book' : 'email', { ...f, estimate, drawing });
      setState(kind === 'book' ? 'booked' : 'emailed');
    } catch (e) {
      setState(e.response?.data?.error || 'That didn\u2019t go through. Please try again.');
    }
  }

  return (
    <section aria-label="Your fence" style={{ maxWidth: 720, margin: '0 auto', padding: '8px 0 32px' }}>
      <p style={{ margin: 0, fontSize: 13, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#2563eb' }}>Your fence</p>
      <h2 style={{ margin: '4px 0', fontSize: 22 }}>{title}</h2>
      {totalIncGst != null && (
        <p style={{ margin: '0 0 6px' }}>
          <strong style={{ fontSize: 30 }}>${money(totalIncGst)}</strong>{' '}
          <span style={{ color: '#64748b' }}>incl. GST, an estimate: confirmed once we&rsquo;ve seen the site</span>
        </p>
      )}
      <ul style={{ margin: '10px 0 16px', padding: 0, listStyle: 'none', border: '1px solid #e2e8f0', borderRadius: 12, background: '#fff' }}>
        {rows.map((r, i) => (
          <li key={i} style={{ display: 'flex', gap: 12, padding: '8px 14px', borderTop: i ? '1px solid #f1f5f9' : 'none', fontSize: 14 }}>
            <span style={{ flex: '0 0 120px', color: '#64748b' }}>{r.label}</span><span>{r.value}</span>
          </li>
        ))}
      </ul>

      {state === 'booked' ? (
        <div role="status" style={{ padding: 16, background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 12 }}>
          <strong>Thanks, your pre-inspection request is in.</strong> We&rsquo;ll be in touch to confirm a time
          {f.email ? ', and we\u2019ve emailed you the drawing and estimate' : ''}.
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" style={mode === 'book' ? go : ghost} onClick={() => setMode('book')}>Book a pre-inspection</button>
            <button type="button" style={mode === 'email' ? go : ghost} onClick={() => setMode('email')}>Send it to my email</button>
          </div>
          {mode && (
            <form onSubmit={e => { e.preventDefault(); send(mode); }}
              style={{ display: 'grid', gap: 10, marginTop: 14, padding: 16, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12 }}>
              <input style={field} placeholder="Your name" value={f.name} onChange={set('name')} required={mode === 'book'} aria-label="Your name" />
              <input style={field} type="email" placeholder="Email" value={f.email} onChange={set('email')} required={mode === 'email'} aria-label="Email" />
              {mode === 'book' && <>
                <input style={field} type="tel" placeholder="Phone" value={f.phone} onChange={set('phone')} aria-label="Phone" />
                <input style={field} placeholder="Address the fence is going at" value={f.address} onChange={set('address')} required aria-label="Address" />
                <input style={field} placeholder="Best days or times for us to come (optional)" value={f.preferredTime} onChange={set('preferredTime')} aria-label="Best time" />
              </>}
              {/* Left empty by people; filled in by form robots. */}
              <input type="text" name="website" value={f.website} onChange={set('website')} tabIndex={-1} autoComplete="off"
                aria-hidden="true" style={{ position: 'absolute', left: -9999, width: 1, height: 1, opacity: 0 }} />
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <button type="submit" style={go} disabled={state === 'sending'}>
                  {state === 'sending' ? 'Sending…' : mode === 'book' ? 'Book it' : 'Email it to me'}
                </button>
                {state === 'emailed' && <span role="status" style={{ color: '#15803d', fontSize: 14 }}>Sent to {f.email}.</span>}
                {state && !['sending', 'emailed'].includes(state) && <span style={{ color: '#b91c1c', fontSize: 14 }}>{state}</span>}
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
