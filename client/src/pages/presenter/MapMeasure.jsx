// Measuring the fence on a satellite map (Kyle, 28/12/2026): find the
// address, tap along the boundary, and each straight length between taps is a
// run, measured by Google. Needs the Google Maps key (Settings › Integrations).
import { useEffect, useRef, useState } from 'react';
import { loadMapsScript } from '../../lib/googleMaps';
import AddressAutocomplete from '../../components/AddressAutocomplete';
import { runsOf } from '../../lib/geo';

const NZ = { lat: -36.8485, lng: 174.7633 };

export default function MapMeasure({ mapsKey, onUse, onCancel, initialAddress }) {
  const el = useRef(null);
  const map = useRef(null);
  const gm = useRef(null);
  const line = useRef(null);
  const dots = useRef([]);
  const [pts, setPts] = useState([]);
  const [err, setErr] = useState('');
  const [addr, setAddr] = useState(initialAddress || '');

  useEffect(() => {
    let dead = false;
    loadMapsScript(mapsKey, ['geometry']).then(g => {
      if (dead || !el.current) return;
      gm.current = g;
      map.current = new g.Map(el.current, {
        center: NZ, zoom: 12, mapTypeId: 'satellite', tilt: 0,
        streetViewControl: false, fullscreenControl: false, mapTypeControl: false, clickableIcons: false,
      });
      line.current = new g.Polyline({ map: map.current, strokeColor: '#facc15', strokeWeight: 4 });
      map.current.addListener('click', e => setPts(p => [...p, { lat: e.latLng.lat(), lng: e.latLng.lng() }]));
    }).catch(() => setErr('Google Maps could not load. Check the key in Settings › Integrations.'));
    return () => { dead = true; };
  }, [mapsKey]);

  // The line and its corners.
  useEffect(() => {
    const g = gm.current;
    if (!g || !line.current) return;
    line.current.setPath(pts);
    dots.current.forEach(d => d.setMap(null));
    dots.current = pts.map((p, i) => new g.Marker({
      position: p, map: map.current, label: { text: String(i + 1), color: '#0f172a', fontSize: '11px', fontWeight: '700' },
      icon: { path: g.SymbolPath.CIRCLE, scale: 9, fillColor: '#facc15', fillOpacity: 1, strokeColor: '#0f172a', strokeWeight: 1.5 },
    }));
  }, [pts]);

  const runs = runsOf(pts, gm.current);
  const totalM = runs.reduce((t, m) => t + m, 0);

  function goTo(a, where) {
    if (!map.current || !where?.lat) return;
    map.current.setCenter({ lat: where.lat, lng: where.lng });
    map.current.setZoom(20);
    setAddr(where.formatted || a.street);
  }

  return (
    <div role="dialog" aria-label="Measure on the map" style={{ position: 'fixed', inset: 0, zIndex: 70, display: 'flex', flexDirection: 'column', background: '#fff' }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 14px', flexWrap: 'wrap', borderBottom: '1px solid #e2e8f0' }}>
        <strong style={{ fontSize: 16 }}>Measure on the map</strong>
        <div style={{ flex: '1 1 300px', minWidth: 220 }}>
          <AddressAutocomplete value={addr} onChange={setAddr} onSelect={goTo} mapsKey={mapsKey} placeholder="Find the address…" />
        </div>
      </div>
      <p style={{ margin: 0, padding: '8px 14px', fontSize: 13, color: '#475569', background: '#f8fafc' }}>
        Tap along where the fence goes: each corner is a tap, and each straight length between taps is a run.
      </p>
      {err ? <p style={{ padding: 20, color: '#b91c1c' }}>{err}</p> : <div ref={el} style={{ flex: 1 }} data-testid="measure-map" />}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', borderTop: '1px solid #e2e8f0', background: '#f8fafc', flexWrap: 'wrap' }}>
        <span style={{ marginRight: 'auto', fontSize: 14, color: '#334155' }}>
          {runs.length ? `${runs.length} run${runs.length === 1 ? '' : 's'}: ${runs.map(m => `${m}m`).join(' + ')} = ${totalM.toFixed(1)}m` : 'Nothing measured yet'}
        </span>
        <button type="button" onClick={() => setPts(p => p.slice(0, -1))} disabled={!pts.length} style={ghost}>Undo</button>
        <button type="button" onClick={() => setPts([])} disabled={!pts.length} style={ghost}>Clear</button>
        <button type="button" onClick={onCancel} style={ghost}>Cancel</button>
        <button type="button" onClick={() => onUse(runs, addr)} disabled={!runs.length} style={go}>Use these runs</button>
      </div>
    </div>
  );
}

const ghost = { padding: '10px 16px', fontSize: 14, fontWeight: 600, borderRadius: 9, border: '1.5px solid #cbd5e1', background: '#fff', cursor: 'pointer' };
const go = { ...ghost, border: 'none', background: '#2563eb', color: '#fff' };
