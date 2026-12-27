// Settings › Integrations: Google Maps, and the online Fence calculator
// (Kyle, 28/12/2026).
import { useEffect, useState } from 'react';
import api from '../../lib/api';
import { forgetMapsKey } from '../../lib/googleMaps';

const box = { padding: '14px 16px', border: '1px solid var(--color-border)', borderRadius: 8, marginBottom: 14 };
const input = { flex: '1 1 320px', padding: '9px 11px', fontSize: 14, border: '1px solid var(--color-border)', borderRadius: 8, fontFamily: 'monospace' };
const btn = { padding: '9px 16px', fontSize: 14, fontWeight: 600, border: 'none', borderRadius: 8, background: '#2563eb', color: '#fff', cursor: 'pointer' };

export default function MapsIntegration() {
  const [maps, setMaps] = useState(null);
  const [key, setKey] = useState('');
  const [msg, setMsg] = useState('');
  const [online, setOnline] = useState(null);
  const [onlineMsg, setOnlineMsg] = useState('');

  useEffect(() => {
    api.get('/settings/maps').then(r => { setMaps(r.data); setKey(r.data.apiKey || ''); }).catch(() => setMaps({ provider: 'openstreetmap' }));
    api.get('/fence-calculator/online-settings').then(r => setOnline(r.data)).catch(() => {});
  }, []);

  async function saveKey(next) {
    setMsg('');
    try {
      const { data } = await api.put('/settings/maps', { apiKey: next });
      setMaps(data); setKey(data.apiKey || ''); forgetMapsKey();
      setMsg(data.apiKey ? 'Saved. Address search and the map now use Google.' : 'Removed. Back to OpenStreetMap.');
    } catch (e) { setMsg(e.response?.data?.error || 'Could not save it'); }
  }
  async function saveOnline(patch) {
    setOnlineMsg('');
    try {
      const { data } = await api.put('/fence-calculator/online-settings', { ...online, ...patch });
      setOnline(data); setOnlineMsg('Saved.');
    } catch (e) { setOnlineMsg(e.response?.data?.error || 'Could not save it'); }
  }
  const google = maps?.provider === 'google';
  const link = `${window.location.origin}/build-your-fence`;

  return (
    <>
      <div style={{ ...box, background: google ? '#eff6ff' : '#f0fdf4', borderColor: google ? '#bfdbfe' : '#bbf7d0' }}>
        <div style={{ fontSize: 14, fontWeight: 600 }}>🗺 Maps — {google ? 'Google Maps' : 'OpenStreetMap (free, until a Google key is added)'}</div>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted, #64748b)', margin: '6px 0 10px' }}>
          Paste a Google Maps API key to use Google for address search, the jobs map and the satellite view in the
          online Fence calculator. In Google Cloud, enable <strong>Maps JavaScript API</strong>, <strong>Places API (New)</strong> and
          <strong> Geocoding API</strong>, and restrict the key to this app&rsquo;s address and the website&rsquo;s.
          With no key, OpenStreetMap is used as before.
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input style={input} value={key} onChange={e => setKey(e.target.value)} placeholder="AIza…" aria-label="Google Maps API key" spellCheck={false} />
          <button type="button" style={btn} onClick={() => saveKey(key.trim())}>Save</button>
          {google && <button type="button" style={{ ...btn, background: '#64748b' }} onClick={() => saveKey('')}>Remove</button>}
        </div>
        {msg && <p style={{ fontSize: 13, margin: '8px 0 0' }}>{msg}</p>}
      </div>

      {online && (
        <div style={box}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>🧱 Online Fence calculator</div>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted, #64748b)', margin: '6px 0 10px' }}>
            Customers build their fence on the website, see the drawing and price, email it to themselves, and book a
            pre-inspection, which comes in as a New Lead with the drawing. Link to it or embed it from the website: <a href={link} target="_blank" rel="noreferrer">{link}</a>
          </p>
          <p style={{ fontSize: 13, margin: '0 0 10px' }}>
            <strong>Try it first, as staff:</strong>{' '}
            <a href={`${link}/trial`} target="_blank" rel="noreferrer">{link}/trial</a> works for anyone signed in,
            even while it&rsquo;s switched off. It&rsquo;s also in the Sales Presenter: add a product with the
            Calculator Type &ldquo;Build Your Fence&rdquo; in Presenter Setup, where it can also go on a job&rsquo;s quote.
            Trial emails and bookings are marked [Trial].</p>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, marginBottom: 8 }}>
            <input type="checkbox" checked={online.enabled} onChange={e => saveOnline({ enabled: e.target.checked })} />
            Switched on
          </label>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, marginBottom: 8 }}>
            <input type="checkbox" checked={online.showPrices} onChange={e => saveOnline({ showPrices: e.target.checked })} />
            Show prices (as an estimate, confirmed at the pre-inspection)
          </label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 14 }}>
            Bookings are emailed to
            <input style={{ ...input, fontFamily: 'inherit', flex: '0 1 280px' }} defaultValue={online.notifyEmail}
              aria-label="Bookings are emailed to" onBlur={e => e.target.value !== online.notifyEmail && saveOnline({ notifyEmail: e.target.value })} />
          </div>
          {onlineMsg && <p style={{ fontSize: 13, margin: '8px 0 0' }}>{onlineMsg}</p>}
        </div>
      )}
    </>
  );
}
