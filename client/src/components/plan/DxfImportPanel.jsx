import { useMemo, useState } from 'react';
import { UNIT_CHOICES } from './dxfImport';
import styles from './DxfImportPanel.module.css';

// What was found in somebody else's file, before any of it becomes a drawing.
//
// A floor plan exported from ArcSite is not only the room. It carries the
// dimension lines, their text, the title block, a north arrow — and a scan of
// a house carries the rooms off it as well. Taking the lot in silently would
// put the title block on the job as a wall, and taking only the biggest would
// quietly drop the garage.
//
// So it is shown: here is every outline we could read, here is what each one
// measures, tick the ones you want. The figures are the point of the exercise
// — somebody who scanned a 4.2m room and is looking at 4.2m knows the import
// worked, and somebody looking at 420m knows the unit is wrong before it is
// on a quote rather than after.

const fmt = v => (v >= 100 ? v.toFixed(0) : v.toFixed(2));

export default function DxfImportPanel({ read, fileName, onUnit, onCancel, onBringIn }) {
  const [chosen, setChosen] = useState(() => {
    // Everything closed is ticked to begin with, since a closed outline is
    // almost always a room and a loose run almost always a dimension line
    // that happened to be long enough to survive. Both are still the
    // person's to change.
    const start = new Set();
    read.outlines.forEach((o, i) => { if (o.closed) start.add(i); });
    // Nothing closed at all — a single run of walls is still worth having, so
    // the longest is offered rather than an empty list and no obvious move.
    if (!start.size && read.outlines.length) start.add(0);
    return start;
  });

  const toggle = i => setChosen(was => {
    const next = new Set(was);
    if (next.has(i)) next.delete(i); else next.add(i);
    return next;
  });

  const picked = useMemo(
    () => read.outlines.filter((_, i) => chosen.has(i)), [read.outlines, chosen]);

  const ignoredSaid = read.ignored.slice(0, 3)
    .map(x => `${x.count} ${x.kind.toLowerCase()}`).join(', ');

  return (
    <div className={styles.sheet} role="dialog" aria-label="Import a drawing">
      <div className={styles.panel}>
        <header className={styles.head}>
          <div>
            <h2 className={styles.title}>Bring in a drawing</h2>
            <p className={styles.from}>{fileName}</p>
          </div>
          <button type="button" className={styles.x} onClick={onCancel} aria-label="Cancel">✕</button>
        </header>

        {/* The unit decides every measurement below it, so it is said out loud
            and can be corrected. A file that did not state its own is marked
            as a guess rather than presented as read. */}
        <div className={read.unit.stated ? styles.unit : styles.unitGuess}>
          <label>
            <span>
              {read.unit.stated
                ? 'The file says it is drawn in'
                : 'The file does not say what it is drawn in — assuming'}
            </span>
            <select
              value={UNIT_CHOICES.find(u => u.metres === read.unit.metres)?.key || 'mm'}
              onChange={e => onUnit(
                UNIT_CHOICES.find(u => u.key === e.target.value)?.metres || 0.001)}
            >
              {UNIT_CHOICES.map(u => (
                <option key={u.key} value={u.key}>{u.name}</option>
              ))}
            </select>
          </label>
          {!read.unit.stated && (
            <em>Check a wall below against what you measured before using it.</em>
          )}
        </div>

        {read.outlines.length === 0 ? (
          <p className={styles.nothing}>
            Nothing in this file reads as an outline. If it came from ArcSite,
            export it as DXF rather than PDF or PNG — a picture of a plan has
            no measurements in it to read.
          </p>
        ) : (
          <ul className={styles.list}>
            {read.outlines.map((o, i) => (
              <li key={i}>
                <label className={chosen.has(i) ? styles.rowOn : styles.row}>
                  <input type="checkbox" checked={chosen.has(i)} onChange={() => toggle(i)} />
                  <Thumb outline={o} />
                  <span className={styles.what}>
                    <strong>
                      {o.closed ? 'Closed outline' : 'Run of walls'}
                      {o.layer && o.layer !== '0' ? ` · ${o.layer}` : ''}
                    </strong>
                    <em>
                      {fmt(o.metres)}m round
                      {o.area > 0 ? ` · ${fmt(o.area)}m²` : ''}
                      {` · ${o.points.length} corners`}
                    </em>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}

        {ignoredSaid && (
          <p className={styles.ignored}>
            Left out: {ignoredSaid}
            {read.ignored.length > 3 ? ' and more' : ''} — dimensions, labels and
            symbols are drawing about the room rather than the room.
          </p>
        )}

        <footer className={styles.foot}>
          <button type="button" className={styles.ghost} onClick={onCancel}>Cancel</button>
          <button
            type="button"
            className={styles.go}
            disabled={picked.length === 0}
            onClick={() => onBringIn(picked)}
          >
            {picked.length === 0
              ? 'Nothing ticked'
              : `Bring in ${picked.length} ${picked.length === 1 ? 'outline' : 'outlines'}`}
          </button>
        </footer>
      </div>
    </div>
  );
}

// A small picture of the outline, because "closed outline, 15.6m round" is
// three rooms off the same scan and the shape is what tells them apart.
function Thumb({ outline }) {
  const { points, closed } = outline;
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const w = Math.max(Math.max(...xs) - minX, 1e-6);
  const h = Math.max(Math.max(...ys) - minY, 1e-6);
  // Fitted into the box rather than drawn to scale: these sit side by side to
  // be told apart, and a cupboard beside a house would be a single pixel.
  const pad = 2;
  const k = Math.min((44 - pad * 2) / w, (44 - pad * 2) / h);
  const at = p => `${(p.x - minX) * k + pad},${(p.y - minY) * k + pad}`;
  return (
    <svg className={styles.thumb} viewBox="0 0 44 44" aria-hidden="true">
      <polyline
        points={points.map(at).join(' ') + (closed && points.length ? ' ' + at(points[0]) : '')}
        fill={closed ? 'rgba(37,99,235,0.12)' : 'none'}
        stroke="#2563eb" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"
      />
    </svg>
  );
}

// Where the measurements are coming from.
//
// The file picker is the fallback, not the front door. A drawing scanned in
// ArcSite has already been pulled onto this job — picture and measurements
// together — so asking somebody to go and find the same file again in Windows
// Explorer is asking them to do by hand what the job already did for them.
export function DxfSourcePanel({ sources, onPick, onChooseFile, onCancel, busyId }) {
  return (
    <div className={styles.sheet} role="dialog" aria-label="Where from">
      <div className={styles.panel}>
        <header className={styles.head}>
          <div>
            <h2 className={styles.title}>Bring in a drawing</h2>
            <p className={styles.from}>
              {sources.length === 1
                ? 'One drawing came from ArcSite with its measurements'
                : `${sources.length} drawings came from ArcSite with their measurements`}
            </p>
          </div>
          <button type="button" className={styles.x} onClick={onCancel} aria-label="Cancel">✕</button>
        </header>

        <ul className={styles.list}>
          {sources.map(src => (
            <li key={src.id}>
              <button type="button" className={styles.source}
                disabled={!!busyId} onClick={() => onPick(src)}>
                <span className={styles.sourceIcon} aria-hidden="true">📐</span>
                <span className={styles.what}>
                  <strong>{src.filename}</strong>
                  <em>{busyId === src.id ? 'Reading…' : 'From ArcSite'}</em>
                </span>
              </button>
            </li>
          ))}
        </ul>

        <footer className={styles.foot}>
          <button type="button" className={styles.ghost} onClick={onChooseFile}>
            Choose a file instead
          </button>
          <button type="button" className={styles.ghost} onClick={onCancel}>Cancel</button>
        </footer>
      </div>
    </div>
  );
}
