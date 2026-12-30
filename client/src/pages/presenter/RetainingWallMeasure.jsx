import { useState, useEffect, useMemo } from 'react';
import api from '../../lib/api';
import RunPlanner from '../../components/plan/RunPlanner';
import usePlan from '../../components/plan/usePlan';
import { segmentsOf } from '../../components/plan/planGeometry';
import { shapesOf, activeIdOf, drawnShapes } from '../../components/plan/planShapes';
import { planToDataUrl } from '../../components/plan/planSvg';
import { satelliteMetres, backdropFor } from '../../components/plan/backdrop';
import { CONSENT_WARNING } from './retainingWall';
import wiz from './PalingFenceWizard.module.css';
import css from './DeckCalculator.module.css';

// Measuring a retaining wall (Kyle, 31/12/2026): typed, drawn (over the
// site's satellite picture where the job has one), measured on the map, or
// taken off a drawing on the job. A wall is one or more runs: an L, a U, a
// wall with returns. Runs drawn joined share their corner post.
//
// The answer: { runs: [{ lengthM, line }], lines: [[{x, y}]] | null, from }
// where `line` numbers the joined line each run is on, and `lines` is where
// the runs lie, in metres, for the plan on the technical drawing.

const r2 = v => Math.round(v * 100) / 100;

/** Runs and where they lie, from shapes on a drawing. */
export function runsFromShapes(shapes) {
  const runs = []; const lines = [];
  drawnShapes(shapes).forEach((sh, line) => {
    const pts = sh.closed && sh.points.length > 2 ? [...sh.points, sh.points[0]] : sh.points;
    const segs = segmentsOf(sh.points, sh.closed).filter(x => x.metres > 0.005);
    if (!segs.length) return;
    lines.push(pts.map(p => ({ x: p.x, y: p.y })));
    for (const s of segs) runs.push({ lengthM: r2(s.metres), line });
  });
  return { runs, lines };
}

/** The drawing pad, with the site's satellite picture under it to trace over. */
export function WallDrawPane({ site, mapsKey, onCancel, onUse }) {
  const pad = usePlan(null);
  const lat = Number(site?.lat); const lng = Number(site?.lng);
  const canSatellite = !!mapsKey && Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0);
  const [backdrop, setBackdrop] = useState(null);
  const [moving, setMoving] = useState(false);
  const show = (zoom = 20) => {
    const size = satelliteMetres(lat, zoom);
    setBackdrop(b => ({ kind: 'satellite', lat, lng, zoom, x0: -size / 2, y0: -size / 2, widthM: size, heightM: size, opacity: b?.opacity ?? 0.7 }));
  };
  // The picture is there from the start where the job has a place on the map.
  useEffect(() => { if (canSatellite) show(20); }, [canSatellite]); // eslint-disable-line react-hooks/exhaustive-deps
  const got = useMemo(() => runsFromShapes(pad.shapes), [pad.shapes]);
  const total = got.runs.reduce((t, r) => t + r.lengthM, 0);
  return (
    <div className={wiz.drawPane} role="dialog" aria-label="Draw the wall">
      <RunPlanner
        points={pad.points} closed={pad.closed} onChange={pad.setActiveShape}
        shapes={pad.shapes} activeId={pad.activeId} onShapes={pad.setShapes}
        colour="#8b5e34" fill
        backdrop={backdropFor(backdrop, mapsKey)}
        moveBackdrop={moving}
        onBackdropMove={(at, done) => { setBackdrop(b => ({ ...b, ...at })); if (done) setMoving(false); }}
        hint={canSatellite
          ? 'Trace the wall over the satellite picture: press and drag out each run. Carry on from the end of a run for a corner (an L or a U). Type over any measurement to make it exact.'
          : 'Press and drag out each run. Carry on from the end of a run for a corner (an L or a U), or start anywhere else for a separate wall. Type over any measurement to make it exact.'}
      />
      <div className={wiz.drawBar}>
        <span className={wiz.drawRead}>
          {got.runs.length ? `${got.runs.length} run${got.runs.length === 1 ? '' : 's'} · ${total.toFixed(2)}m` : 'Nothing drawn yet'}
        </span>
        {canSatellite && (
          <>
            <button type="button" className={wiz.ghost} data-testid="wall-satellite"
              onClick={() => (backdrop ? setBackdrop(null) : show(20))}>{backdrop ? 'Hide satellite' : 'Satellite'}</button>
            {backdrop && (
              <>
                <select aria-label="Satellite zoom" value={backdrop.zoom} onChange={e => show(Number(e.target.value))}>
                  <option value={18}>Further out</option>
                  <option value={19}>Out</option>
                  <option value={20}>Close</option>
                  <option value={21}>Closest</option>
                </select>
                <button type="button" className={wiz.ghost} aria-pressed={moving} onClick={() => setMoving(m => !m)}>
                  {moving ? 'Done moving' : 'Move picture'}
                </button>
              </>
            )}
          </>
        )}
        {!canSatellite && mapsKey && <span style={{ fontSize: 12, color: '#64748b' }}>No satellite picture: the job has no place on the map yet.</span>}
        <button type="button" className={wiz.ghost} onClick={onCancel}>Cancel</button>
        <button type="button" className={wiz.go} disabled={!got.runs.length} onClick={() => onUse(got)}>Use this wall</button>
      </div>
    </div>
  );
}

/** The drawn or mapped answer, and the way back to change it. */
export function DrawnWall({ value, onOpen, openLabel }) {
  const runs = value?.runs || [];
  return (
    <div className={wiz.runsBlock}>
      {runs.length > 0 && (
        <ul className={wiz.runList}>
          {runs.map((r, i) => <li key={i}><span>Run {i + 1}</span><strong>{r.lengthM.toFixed(2)}m</strong></li>)}
          <li className={wiz.runTotal}>
            <span>{runs.length} run{runs.length === 1 ? '' : 's'}</span>
            <strong>{runs.reduce((t, r) => t + r.lengthM, 0).toFixed(2)}m</strong>
          </li>
        </ul>
      )}
      <div className={wiz.runActions}>
        <button type="button" className={runs.length ? wiz.ghost : wiz.go} onClick={onOpen}>
          {runs.length ? (openLabel ? 'Measure it again' : 'Draw it again') : (openLabel || 'Open the drawing pad')}
        </button>
      </div>
    </div>
  );
}

/** Typed: a length per run, each turning a corner from the last. */
export function TypedWall({ value, set }) {
  const [runs, setRuns] = useState(() => (value?.runs?.length ? value.runs.map(r => r.lengthM) : [0]));
  const [apart, setApart] = useState(() => !!value?.runs?.some(r => r.line !== 0));
  const usable = runs.filter(m => m > 0);
  return (
    <div className={wiz.runsBlock}>
      <div className={wiz.typed}>
        {runs.map((m, i) => (
          <label key={i} className={wiz.typedRow}>
            <span>Run {i + 1}</span>
            <input type="number" inputMode="decimal" min="0" step="0.1" aria-label={`Run ${i + 1} length`}
              value={m || ''} onChange={e => { const n = parseFloat(e.target.value); setRuns(cur => cur.map((x, k) => (k === i ? (Number.isFinite(n) ? n : 0) : x))); }} />
            <em>m</em>
            {runs.length > 1 && (
              <button type="button" className={wiz.drop} aria-label={`Remove run ${i + 1}`}
                onClick={() => setRuns(cur => cur.filter((_, k) => k !== i))}>✕</button>
            )}
          </label>
        ))}
      </div>
      {runs.length > 1 && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, margin: '8px 0' }}>
          <input type="checkbox" checked={apart} onChange={e => setApart(e.target.checked)} />
          Separate walls (not joined at the corners)
        </label>
      )}
      <div className={wiz.runActions}>
        <button type="button" className={wiz.ghost} onClick={() => setRuns(cur => [...cur, 0])}>+ Another run</button>
        {usable.length > 0 && (
          <button type="button" className={wiz.go}
            onClick={() => set({ runs: usable.map((m, i) => ({ lengthM: r2(m), line: apart ? i : 0 })), lines: null })}>
            Next · {usable.reduce((t, m) => t + m, 0).toFixed(2)}m
          </button>
        )}
      </div>
    </div>
  );
}

/** A drawing already on the job: pick the drawing, then the line the wall is. */
export function ExistingWall({ jobId, value, set }) {
  const [list, setList] = useState(null);
  const [choice, setChoice] = useState(null);
  const [shapeId, setShapeId] = useState('all');
  useEffect(() => {
    let gone = false;
    api.get(`/jobs/${jobId}/attachments`)
      .then(r => { if (!gone) setList((r.data || []).filter(a => a.plan_json && drawnShapes(shapesOf(a.plan_json)).length)); })
      .catch(() => { if (!gone) setList([]); });
    return () => { gone = true; };
  }, [jobId]);
  useEffect(() => { if (list && list.length === 1 && !choice) setChoice(list[0]); }, [list, choice]);
  const shapes = choice ? drawnShapes(shapesOf(choice.plan_json)) : [];
  const open = shapes.filter(s => !s.closed);
  const options = [...(open.length ? [{ id: 'all', label: open.length > 1 ? `All ${open.length} lines` : 'The line', shapes: open }] : []),
    ...shapes.map((s, i) => ({ id: s.id, label: `Shape ${i + 1}${s.closed ? ' (closed)' : ''}`, shapes: [s] }))];
  const opt = options.find(o => o.id === shapeId) || options[0];
  const got = opt ? runsFromShapes(opt.shapes) : { runs: [] };
  const title = a => String(a.filename || 'Drawing').replace(/\.svg$/i, '');
  const thumb = a => {
    try {
      const act = activeIdOf(a.plan_json);
      return planToDataUrl({ ...a.plan_json, others: shapesOf(a.plan_json).filter(x => x.id !== act), title: title(a) });
    } catch { return null; }
  };
  if (list === null) return <div className={wiz.runsBlock}><p style={{ color: '#64748b' }}>Looking for drawings on this job…</p></div>;
  if (!list.length) return <div className={wiz.runsBlock}><p style={{ color: '#64748b' }}>There are no drawings with measurements on this job yet. Go back and enter or draw the wall here.</p></div>;
  const card = on => ({ border: on ? '2px solid #8b5e34' : '1px solid #cbd5e1', background: on ? '#fef3c7' : '#fff', borderRadius: 10, padding: 8, cursor: 'pointer', width: 180, textAlign: 'left' });
  return (
    <div className={wiz.runsBlock}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {list.map(a => {
          const src = thumb(a);
          return (
            <button key={a.id} type="button" style={card(choice?.id === a.id)} onClick={() => { setChoice(a); setShapeId('all'); }}>
              {src && <img src={src} alt="" style={{ width: '100%', borderRadius: 6 }} />}
              <strong style={{ display: 'block', fontSize: 13 }}>{title(a)}</strong>
            </button>
          );
        })}
      </div>
      {options.length > 1 && (
        <div role="radiogroup" aria-label="Which line" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          {options.map(o => (
            <button key={o.id} type="button" role="radio" aria-checked={opt?.id === o.id} style={card(opt?.id === o.id)} onClick={() => setShapeId(o.id)}>{o.label}</button>
          ))}
        </div>
      )}
      {got.runs.length > 0 && (
        <ul className={wiz.runList}>
          {got.runs.map((r, i) => <li key={i}><span>Run {i + 1}</span><strong>{r.lengthM.toFixed(2)}m</strong></li>)}
        </ul>
      )}
      <div className={wiz.runActions}>
        <button type="button" className={wiz.go} disabled={!got.runs.length}
          onClick={() => set({ ...got, from: choice ? title(choice) : '' })}>
          {value?.runs?.length ? 'Use this instead' : 'Use this drawing'}
        </button>
      </div>
    </div>
  );
}

/**
 * The height of each run at each end (Kyle, 31/12/2026): the same at both
 * ends for a level run; different for one that slopes or a return that steps
 * down. A run joined to the last starts at the height that one ended.
 */
export function WallHeights({ runs, value, set, consentOverMm }) {
  const [rows, setRows] = useState(() => runs.map((r, i) => ({
    start: value?.[i]?.startMm ?? '', end: value?.[i] && value[i].endMm !== value[i].startMm ? value[i].endMm : '',
    slope: !!(value?.[i] && value[i].endMm !== value[i].startMm),
  })));
  const change = (i, k, v) => setRows(cur => cur.map((row, j) => {
    if (j === i) return { ...row, [k]: v };
    // The next run, joined, starts where this one ends, until it's typed.
    if (j === i + 1 && runs[j].line === runs[i].line && (k === 'end' || (k === 'start' && !cur[i].slope)) && !row.typedStart) return { ...row, start: v };
    return row;
  }));
  const read = rows.map(row => {
    const s = Math.round(Number(row.start) || 0);
    const e = row.slope ? Math.round(Number(row.end) || 0) : s;
    return { startMm: s, endMm: e };
  });
  const ok = read.every(h => Math.max(h.startMm, h.endMm) > 0);
  const tallest = Math.max(0, ...read.flatMap(h => [h.startMm, h.endMm]));
  return (
    <div className={wiz.runsBlock} data-testid="wall-heights">
      <div className={wiz.typed}>
        {runs.map((r, i) => (
          <div key={i} style={{ borderBottom: '1px solid #e2e8f0', padding: '6px 0' }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <strong style={{ minWidth: 110 }}>Run {i + 1} · {r.lengthM}m</strong>
              <label className={wiz.typedRow} style={{ margin: 0 }}>
                <span>{rows[i].slope ? 'Start' : 'Height'}</span>
                <input type="number" inputMode="numeric" min="0" step="50" aria-label={`Run ${i + 1} ${rows[i].slope ? 'start height' : 'height'}`}
                  value={rows[i].start} onChange={e => { change(i, 'start', e.target.value); setRows(cur => cur.map((x, j) => (j === i ? { ...x, typedStart: true } : x))); }} />
                <em>mm</em>
              </label>
              {rows[i].slope && (
                <label className={wiz.typedRow} style={{ margin: 0 }}>
                  <span>End</span>
                  <input type="number" inputMode="numeric" min="0" step="50" aria-label={`Run ${i + 1} end height`}
                    value={rows[i].end} onChange={e => change(i, 'end', e.target.value)} />
                  <em>mm</em>
                </label>
              )}
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, color: '#475569' }}>
                <input type="checkbox" checked={rows[i].slope} aria-label={`Run ${i + 1} slopes`}
                  onChange={e => setRows(cur => cur.map((x, j) => (j === i ? { ...x, slope: e.target.checked, end: x.end || x.start } : x)))} />
                Slopes or steps down
              </label>
            </div>
          </div>
        ))}
      </div>
      {tallest > consentOverMm && <p className={css.warn} role="note">{CONSENT_WARNING}</p>}
      <div className={wiz.runActions}>
        <button type="button" className={wiz.go} disabled={!ok} onClick={() => set(read)}>
          {ok ? `Next · up to ${tallest}mm` : 'Next'}
        </button>
      </div>
    </div>
  );
}
