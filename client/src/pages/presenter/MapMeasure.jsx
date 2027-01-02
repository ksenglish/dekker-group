// Measuring on the satellite picture (Kyle, 28/12/2026; redone 2/1/2027).
// Find the address, and the site's satellite picture goes under the normal
// drawing pad, to scale, with a scale bar: press and drag out each straight
// length over it, as in any drawing, and type over a measurement to make it
// exact. Each straight length is a run. This replaces tapping point to point
// on a Google map. Needs the Google Maps key (Settings › Integrations).
import { useEffect, useMemo, useState } from 'react';
import { loadMapsScript } from '../../lib/googleMaps';
import AddressAutocomplete from '../../components/AddressAutocomplete';
import RunPlanner from '../../components/plan/RunPlanner';
import usePlan from '../../components/plan/usePlan';
import { satelliteMetres, backdropFor } from '../../components/plan/backdrop';
import { runsFromShapes } from './RetainingWallMeasure';
import wiz from './PalingFenceWizard.module.css';

// The picture for a place at a zoom, centred on the drawing's origin.
export function satelliteAt(place, zoom = 20, opacity = 0.75) {
  const size = satelliteMetres(place.lat, zoom);
  return { kind: 'satellite', lat: place.lat, lng: place.lng, zoom, x0: -size / 2, y0: -size / 2, widthM: size, heightM: size, opacity };
}

// initialPlace: the job's site { lat, lng }, where it's known; else the
// address it opens with is found on the map.
export default function MapMeasure({ mapsKey, onUse, onCancel, initialAddress, initialPlace = null, what = 'fence' }) {
  const pad = usePlan(null);
  const [addr, setAddr] = useState(initialAddress || '');
  const known = Number.isFinite(Number(initialPlace?.lat)) && Number.isFinite(Number(initialPlace?.lng))
    && (Number(initialPlace.lat) !== 0 || Number(initialPlace.lng) !== 0);
  const [place, setPlace] = useState(known ? { lat: Number(initialPlace.lat), lng: Number(initialPlace.lng) } : null);
  const [backdrop, setBackdrop] = useState(null);
  const [moving, setMoving] = useState(false);
  const [err, setErr] = useState('');

  // The address it opened with, found on the map.
  useEffect(() => {
    if (known || !initialAddress || !mapsKey) return undefined;
    let dead = false;
    loadMapsScript(mapsKey, ['geometry', 'places']).then(g => {
      if (dead || !g.Geocoder) return;
      new g.Geocoder().geocode({ address: initialAddress, region: 'nz' }, (res, status) => {
        const loc = status === 'OK' && res?.[0]?.geometry?.location;
        if (!dead && loc) setPlace({ lat: loc.lat(), lng: loc.lng() });
      });
    }).catch(() => { if (!dead) setErr('Google Maps could not load. Check the key in Settings › Integrations.'); });
    return () => { dead = true; };
  }, [initialAddress, mapsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (place) setBackdrop(b => satelliteAt(place, b?.zoom || 20, b?.opacity ?? 0.75)); }, [place]);

  function goTo(a, where) {
    if (!where?.lat) return;
    setPlace({ lat: Number(where.lat), lng: Number(where.lng) });
    setAddr(where.formatted || a?.street || addr);
  }

  const got = useMemo(() => runsFromShapes(pad.shapes), [pad.shapes]);
  const runs = got.runs.map(r => r.lengthM);
  const totalM = runs.reduce((t, m) => t + m, 0);

  return (
    <div className={wiz.drawPane} role="dialog" aria-label="Measure on the map" style={{ zIndex: 70 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 14px', flexWrap: 'wrap', borderBottom: '1px solid #e2e8f0' }}>
        <strong style={{ fontSize: 16 }}>Measure on the map</strong>
        <div style={{ flex: '1 1 300px', minWidth: 220 }}>
          <AddressAutocomplete value={addr} onChange={setAddr} onSelect={goTo} mapsKey={mapsKey} placeholder="Find the address…" />
        </div>
      </div>
      {err && <p style={{ margin: 0, padding: '8px 14px', color: '#b91c1c' }}>{err}</p>}
      <RunPlanner
        points={pad.points} closed={pad.closed} onChange={pad.setActiveShape}
        shapes={pad.shapes} activeId={pad.activeId} onShapes={pad.setShapes}
        colour="#facc15" fill scaleBar
        backdrop={backdropFor(backdrop, mapsKey)}
        moveBackdrop={moving}
        onBackdropMove={(at, done) => { setBackdrop(b => ({ ...b, ...at })); if (done) setMoving(false); }}
        hint={place
          ? `Trace the ${what} over the satellite picture: press and drag out each straight length. Carry on from the end of one for a corner. Type over any measurement to make it exact.`
          : 'Find the address above and its satellite picture goes under the drawing, to scale.'}
      />
      <div className={wiz.drawBar} style={{ flexWrap: 'wrap' }}>
        <span className={wiz.drawRead} data-testid="map-runs">
          {runs.length ? `${runs.length} run${runs.length === 1 ? '' : 's'}: ${runs.map(m => `${m}m`).join(' + ')} = ${totalM.toFixed(1)}m` : 'Nothing measured yet'}
        </span>
        {place && (
          <>
            <button type="button" className={wiz.ghost} onClick={() => setBackdrop(b => (b ? null : satelliteAt(place)))}>
              {backdrop ? 'Hide satellite' : 'Satellite'}
            </button>
            {backdrop && (
              <>
                <select aria-label="Satellite zoom" value={backdrop.zoom} onChange={e => setBackdrop(b => satelliteAt(place, Number(e.target.value), b.opacity))}>
                  <option value={18}>Further out</option>
                  <option value={19}>Out</option>
                  <option value={20}>Close</option>
                  <option value={21}>Closest</option>
                </select>
                <select aria-label="Satellite strength" value={backdrop.opacity} onChange={e => setBackdrop(b => ({ ...b, opacity: Number(e.target.value) }))}>
                  <option value={0.4}>Faint</option>
                  <option value={0.75}>Clear</option>
                  <option value={1}>Full</option>
                </select>
                <button type="button" className={wiz.ghost} aria-pressed={moving} onClick={() => setMoving(m => !m)}>
                  {moving ? 'Done moving' : 'Move picture'}
                </button>
              </>
            )}
          </>
        )}
        <button type="button" className={wiz.ghost} onClick={onCancel}>Cancel</button>
        <button type="button" className={wiz.go} onClick={() => onUse(runs, addr)} disabled={!runs.length}>Use these runs</button>
      </div>
    </div>
  );
}
