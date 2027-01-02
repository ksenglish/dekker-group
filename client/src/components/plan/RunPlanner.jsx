import { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import {
  snapTo, setSegmentLength, segmentsOf, turnAt, setTurnAt, appendRun, removeSegment,
  areaOf, perimeterOf, placeOnLine, pointOnLine, pruneObjects, nearShape,
  zoomAt, fitView, gridFor, guideSnap, turnBetween, SAME_RUN_DEGREES, TAP_PX,
} from './planGeometry';
import { newShape } from './planShapes';
import styles from './RunPlanner.module.css';

// Drawing something on the ground.
//
// A fence, a retaining wall, the edge of a deck, the outline of a house — all
// the same drawing. Tap along the corners or drag out each wall, pinch to get
// closer, type over any measurement to make it exact, and drop a gate or a
// door onto the line where it goes.
//
// Deliberately knows nothing about what is being drawn. What the walls are
// made of is drawn on top through `overlay`, named through `labelFor`, and
// counted by whoever is using it. The geometry is in planGeometry.js, on its
// own, where it can be checked on paper.

export {
  snapTo, setSegmentLength, segmentsOf, turnAt, setTurnAt, appendRun, removeSegment,
  areaOf, perimeterOf, placeOnLine, pointOnLine, pruneObjects, fitView, gridFor,
};

// What the objects that can be dropped on a line look like. The caller says
// which of these it offers; nothing here assumes a fence.
export const PLAN_OBJECTS = {
  gate: { label: 'Gate', widthM: 1, colour: '#b45309', swing: true },
  door: { label: 'Door', widthM: 0.86, colour: '#0f766e', swing: true },
  window: { label: 'Window', widthM: 1.2, colour: '#0369a1', swing: false },
  opening: { label: 'Opening', widthM: 1, colour: '#64748b', swing: false },
};

// Symbols that stand anywhere on the ground rather than on a line: a post, a
// heat pump's outdoor or indoor unit, a tree (Kyle, 28/12/2026). Sizes are
// the real thing's, in metres, so they come out to scale. Each is
// { id, kind, x, y, rot } on the drawing's `marks`.
export const PLAN_MARKS = {
  post: { label: 'Post', w: 0.15, h: 0.15, colour: '#78350f' },
  heat_pump: { label: 'Heat pump', w: 0.9, h: 0.35, colour: '#0369a1' },
  indoor_unit: { label: 'Indoor unit', w: 0.9, h: 0.25, colour: '#0e7490' },
  tree: { label: 'Tree', w: 3, h: 3, colour: '#15803d' },
};

// The four corners of a mark, turned to its angle, for hit-testing.
function markHit(m, g, slack) {
  const spec = PLAN_MARKS[m.kind];
  if (!spec) return false;
  const a = -((m.rot || 0) * Math.PI) / 180;
  const dx = g.x - m.x;
  const dy = g.y - m.y;
  const lx = dx * Math.cos(a) - dy * Math.sin(a);
  const ly = dx * Math.sin(a) + dy * Math.cos(a);
  return Math.abs(lx) <= spec.w / 2 + slack && Math.abs(ly) <= spec.h / 2 + slack;
}

// A mark drawn in metres, centred on its spot and turned to its angle.
export function MarkShape({ m, unit, selected = false }) {
  const spec = PLAN_MARKS[m.kind];
  if (!spec) return null;
  const { w, h, colour } = spec;
  const line = Math.max(unit * 0.25, 0.02);
  let body;
  if (m.kind === 'tree') {
    body = (
      <>
        <circle r={w / 2} fill={colour} fillOpacity="0.22" stroke={colour} strokeWidth={line} />
        <circle r={w / 2 * 0.62} fill="none" stroke={colour} strokeWidth={line * 0.6} strokeDasharray={`${line * 3} ${line * 2}`} />
        <circle r={Math.max(0.12, w * 0.05)} fill={colour} />
      </>
    );
  } else if (m.kind === 'heat_pump') {
    body = (
      <>
        <rect x={-w / 2} y={-h / 2} width={w} height={h} fill="#e0f2fe" stroke={colour} strokeWidth={line} />
        <circle cx={-w / 2 + h / 2 + 0.04} cy={0} r={h * 0.38} fill="none" stroke={colour} strokeWidth={line * 0.8} />
        <line x1={w * 0.12} y1={-h * 0.3} x2={w * 0.12} y2={h * 0.3} stroke={colour} strokeWidth={line * 0.6} />
        <line x1={w * 0.24} y1={-h * 0.3} x2={w * 0.24} y2={h * 0.3} stroke={colour} strokeWidth={line * 0.6} />
      </>
    );
  } else if (m.kind === 'indoor_unit') {
    body = (
      <>
        <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={h * 0.3} fill="#ecfeff" stroke={colour} strokeWidth={line} />
        <line x1={-w * 0.38} y1={h * 0.15} x2={w * 0.38} y2={h * 0.15} stroke={colour} strokeWidth={line * 0.6} />
      </>
    );
  } else {
    body = <rect x={-w / 2} y={-h / 2} width={w} height={h} fill={colour} stroke={colour} strokeWidth={line * 0.5} />;
  }
  // A post is a fleck at any sensible zoom, so it gets a ring that stays a
  // few pixels across to find it by.
  const ring = Math.max(w, h) / 2 + unit * 1.2;
  return (
    <g transform={`translate(${m.x} ${m.y}) rotate(${m.rot || 0})`} data-mark={m.kind}>
      {m.kind === 'post' && <circle r={Math.max(unit * 0.9, w)} fill="none" stroke={colour} strokeWidth={line * 0.7} />}
      {body}
      {selected && (
        <rect x={-ring} y={-ring * (h / w > 0.6 ? 1 : Math.max(h / w, 0.5))} width={ring * 2}
          height={ring * 2 * (h / w > 0.6 ? 1 : Math.max(h / w, 0.5))}
          fill="none" stroke="#2563eb" strokeWidth={unit * 0.3} strokeDasharray={`${unit} ${unit * 0.6}`} />
      )}
    </g>
  );
}

const uid = () => Math.random().toString(36).slice(2, 10);

// The rail's icons, drawn rather than typed.
//
// A toolbar built out of emoji is at the mercy of whatever font the device
// has: ✏️ is a colour picture on one phone, a black outline on another, and a
// box on a third, and they are all different widths so the rail never lines
// up. These are the same everywhere and take their colour from the button.
const ICON = {
  select: 'M6 3 L6 19.5 L10.2 15.3 L13 21 L15.6 19.8 L12.8 14.3 L19 13.8 Z',
  draw: 'M4 20 L4.9 16.2 L15.8 5.3 L18.7 8.2 L7.8 19.1 Z M14.1 7 L17 9.9',
  move: 'M12 3 L12 21 M3 12 L21 12 M12 3 L9.6 5.4 M12 3 L14.4 5.4'
    + ' M12 21 L9.6 18.6 M12 21 L14.4 18.6 M3 12 L5.4 9.6 M3 12 L5.4 14.4'
    + ' M21 12 L18.6 9.6 M21 12 L18.6 14.4',
  shape: 'M3.5 5.5 L13.5 5.5 L13.5 15.5 L3.5 15.5 Z M18 13.5 L18 20.5 M14.5 17 L21.5 17',
  close: 'M5 7.5 L12 3.5 L19 8.5 L16.4 19 L7.2 18.4 Z',
  bin: 'M5.5 7 L18.5 7 M9.5 7 L9.5 4.5 L14.5 4.5 L14.5 7 M7 7 L8 20 L16 20 L17 7',
  grid: 'M3.5 9 L20.5 9 M3.5 15 L20.5 15 M9 3.5 L9 20.5 M15 3.5 L15 20.5',
  undo: 'M9 7.5 L15 7.5 A5 5 0 1 1 15 17.5 L8.5 17.5 M9 7.5 L12.2 4.4 M9 7.5 L12.2 10.6',
  opening: 'M5.5 20 L5.5 5 L13 5 L13 20 M13 5 A10 10 0 0 1 5.5 15',
  post: 'M10 4 L14 4 L14 20 L10 20 Z M7 20 L17 20',
  heat_pump: 'M3.5 7 L20.5 7 L20.5 17 L3.5 17 Z M9.5 12 m-3.2 0 a3.2 3.2 0 1 0 6.4 0 a3.2 3.2 0 1 0 -6.4 0 M15.5 9.5 L15.5 14.5 M18 9.5 L18 14.5',
  indoor_unit: 'M3.5 8 Q3.5 6 5.5 6 L18.5 6 Q20.5 6 20.5 8 L20.5 13 Q20.5 15 18.5 15 L5.5 15 Q3.5 15 3.5 13 Z M6 12 L18 12 M8 18 L8 20 M12 18 L12 20 M16 18 L16 20',
  tree: 'M12 3.5 a6.5 6.5 0 1 0 0.01 0 Z M12 15 L12 21 M9 21 L15 21',
  backdrop: 'M3.5 5 L20.5 5 L20.5 19 L3.5 19 Z M3.5 15 L9 10 L13 14 L16 11.5 L20.5 15.5 M16 8.5 a1.3 1.3 0 1 0 0.01 0',
};

function Icon({ path, fill = false }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true"
      fill={fill ? 'currentColor' : 'none'} stroke="currentColor"
      strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />
    </svg>
  );
}

export default function RunPlanner({
  points = [],
  closed = false,
  // Things sitting on the line: gates, doors, windows. Each is
  // { id, kind, run, atM, widthM }.
  objects = [],
  onChange,
  // More than one outline on the same ground — a house, a deck and a shed.
  // Optional: given neither of these, this draws the single shape it always
  // did, which is what the calculators want and all they understand.
  // `shapes` is every shape including the active one; `points` above is still
  // the active one's, so nothing below has to know which mode it is in.
  shapes = null,
  activeId = null,
  onShapes = null,
  // Undo handled by whoever owns the drawing, where there is a real history
  // to undo through. Without it this falls back to dropping the last corner.
  onUndo = null,
  canUndo = true,
  // The ground: a metre grid, a tenth of a metre of precision, and walls that
  // run square or at 45° unless that is turned off for an odd boundary.
  snapM = 0.1,
  angleStepDeg = 45,
  minSpanM = 24,
  aspect = 1.6,             // the shape of the plan when it is not filling
  fill = false,             // take the height of whatever it is sitting in
  colour = '#1f2937',
  labelFor,                 // (segment) => extra text after the measurement
  overlay,                  // (ctx) => svg nodes drawn over the walls
  // Which of PLAN_OBJECTS may be dropped on the line. Empty offers none.
  objectKinds = [],
  // Shown for a closed outline, where the ground inside it is the point.
  showArea = false,
  hint = 'Tap the corners, or press and drag out each wall.',
  readOnly = false,
  // Free drawing (Kyle, 29/12/2026), like ArcSite: with more than one shape
  // allowed, a line drawn anywhere away from the open end of the one being
  // drawn starts a separate line there. Off, every line hangs off the last,
  // which is what the older calculators that read one line want.
  separateLines = true,
  // Symbols on the ground (PLAN_MARKS) and which of them the rail offers.
  // Without onMarks there are none, as before.
  marks = null,
  onMarks = null,
  markKinds = [],
  // A satellite view or photo under the drawing, to trace over:
  // { href, x0, y0, widthM, heightM, opacity }, in ground metres. With
  // moveBackdrop on, a press moves it rather than drawing.
  backdrop = null,
  moveBackdrop = false,
  onBackdropMove = null,
  // A scale bar in the corner (Kyle, 2/1/2027). On by itself whenever there
  // is a backdrop, so a satellite picture always says how big it is.
  scaleBar = false,
}) {
  const boxRef = useRef(null);
  const [drag, setDrag] = useState(null);
  const [cursor, setCursor] = useState(null);     // where the next corner would go
  const [editing, setEditing] = useState(null);
  const [typed, setTyped] = useState('');
  const [snapAngles, setSnapAngles] = useState(true);
  const [drawing, setDrawing] = useState(false);  // mid-chain, tapping corners
  // What a press does, said out loud rather than guessed at.
  //
  // One mode that works out whether a press meant to draw a wall, move a
  // corner or pick up a gate gets it wrong sooner or later, and when it does
  // there is nothing the hand can do about it but undo. Pick the tool, and a
  // press only ever does the one thing.
  const [tool, setTool] = useState('draw');      // draw | select | pan
  const panning = tool === 'pan';
  // Which corners a wall being drawn has lined itself up with, so the guides
  // can be drawn to them.
  const [guides, setGuides] = useState([]);
  // The symbol picked out, and one being carried in from the rail.
  const [picked, setPicked] = useState(null);
  const [carrying, setCarrying] = useState(null);   // { kind, x, y, startX, startY }
  const hasMarks = Array.isArray(marks) && typeof onMarks === 'function';
  const markList = hasMarks ? marks : [];

  // ── The other shapes on the same ground ───────────────────────────────────

  const multi = Array.isArray(shapes) && typeof onShapes === 'function';
  const others = useMemo(
    () => (multi ? shapes.filter(s => s.id !== activeId && s.points.length > 0) : []),
    [multi, shapes, activeId]);

  // Everything drawn, for framing the view. One shape on screen and another
  // three paddocks away is still a drawing that does not fit.
  const allPoints = useMemo(
    () => (multi ? shapes.flatMap(s => s.points) : points),
    [multi, shapes, points]);

  // The shape of the view has to be the shape of the box it is drawn in, or a
  // square drawn on it comes out a rectangle and a right angle comes out bent.
  const [shape, setShape] = useState(1 / aspect);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setShape(height / width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Where the plan is looking.
  //
  // It frames what has been drawn until somebody moves it, and then it is
  // theirs. A view that keeps re-framing itself is one that moves the ground
  // out from under the finger drawing on it, and a view that never frames
  // itself opens on an empty patch miles from the fence.
  const [view, setView] = useState(() => fitView(points, 1 / aspect, { minSpan: minSpanM }));
  const [theirs, setTheirs] = useState(false);
  useEffect(() => {
    if (theirs) return;
    setView(v => {
      if (!allPoints.length) return fitView([], shape, { minSpan: minSpanM });
      // Only when the drawing has run off the edge, and never to re-centre on
      // what is already on screen. A view that reframes itself after every
      // corner moves the ground out from under the finger putting the next
      // one down — tap twelve metres along and the second tap lands at seven,
      // because the scale changed between them.
      const edge = v.span * 0.05;
      const fits = allPoints.every(p =>
        p.x >= v.x0 + edge && p.x <= v.x0 + v.span - edge
        && p.y >= v.y0 + edge && p.y <= v.y0 + v.span * shape - edge);
      return fits ? v : fitView(allPoints, shape, { minSpan: minSpanM });
    });
  }, [allPoints, shape, minSpanM, theirs]);

  const w = view.span;
  const h = view.span * shape;
  const step = gridFor(w);
  // One ground metre as a fraction of the view, for sizing marks that should
  // look the same however far in the plan is zoomed.
  const unit = w / 100;

  const toGround = useCallback(event => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!box) return null;
    return {
      x: view.x0 + ((event.clientX - box.left) / box.width) * w,
      y: view.y0 + ((event.clientY - box.top) / box.height) * h,
    };
  }, [view, w, h]);

  const onGrid = useCallback(g => ({
    x: Math.round(g.x / snapM) * snapM,
    y: Math.round(g.y / snapM) * snapM,
  }), [snapM]);

  const live = drag?.kind === 'vertex'
    ? points.map((p, i) => (i === drag.index ? drag.to : p))
    : points;
  const segs = useMemo(() => segmentsOf(live, closed), [live, closed]);
  const held = pruneObjects(objects, live, closed);

  // A separate line, started with what has been drawn of it already.
  const startShapeWith = useCallback(pts => {
    const fresh = { ...newShape(), points: pts };
    onShapes([...shapes, fresh], fresh.id);
  }, [shapes, onShapes]);

  const startNewShape = useCallback(() => {
    if (!multi) return null;
    const fresh = newShape();
    onShapes([...shapes, fresh], fresh.id);
    setDrawing(false);
    setCursor(null);
    return fresh;
  }, [multi, shapes, onShapes]);

  const selectShape = useCallback(id => {
    if (!multi || id === activeId) return;
    onShapes(shapes, id);
    setDrawing(false);
    setCursor(null);
  }, [multi, shapes, activeId, onShapes]);

  const deleteShape = useCallback(() => {
    if (!multi) return;
    const rest = shapes.filter(s => s.id !== activeId);
    const list = rest.length ? rest : [newShape()];
    onShapes(list, list[list.length - 1].id);
    setDrawing(false);
    setCursor(null);
  }, [multi, shapes, activeId, onShapes]);

  // ── Zooming and moving about ──────────────────────────────────────────────

  const zoom = useCallback((factor, focus) => {
    setTheirs(true);
    setView(v => zoomAt(v, focus || { x: v.x0 + v.span / 2, y: v.y0 + (v.span * shape) / 2 },
      factor, { minSpan: 1, maxSpan: 4000 }));
  }, [shape]);

  function onWheel(event) {
    if (readOnly) return;
    event.preventDefault();
    const at = toGround(event);
    if (at) zoom(event.deltaY < 0 ? 1.18 : 1 / 1.18, at);
  }

  // Two fingers: pinch to zoom, and move them together to move the plan.
  const pinch = useRef(null);
  const touches = useRef(new Map());

  function startPinch() {
    const two = [...touches.current.values()].slice(0, 2);
    if (two.length < 2) return;
    pinch.current = {
      gap: Math.hypot(two[0].x - two[1].x, two[0].y - two[1].y),
      mid: { x: (two[0].x + two[1].x) / 2, y: (two[0].y + two[1].y) / 2 },
      view,
    };
    setDrag(null);
    setDrawing(false);
  }

  function movePinch() {
    const two = [...touches.current.values()].slice(0, 2);
    if (two.length < 2 || !pinch.current) return;
    const box = boxRef.current?.getBoundingClientRect();
    if (!box) return;
    const gap = Math.hypot(two[0].x - two[1].x, two[0].y - two[1].y);
    const mid = { x: (two[0].x + two[1].x) / 2, y: (two[0].y + two[1].y) / 2 };
    const start = pinch.current;
    const factor = start.gap > 0 ? gap / start.gap : 1;

    // Zoom about the point between the fingers, then slide by however far
    // that point has travelled, so the plan follows the hand.
    const spanBefore = start.view.span;
    const span = Math.min(4000, Math.max(1, spanBefore / factor));
    const k = span / spanBefore;
    const focusGround = {
      x: start.view.x0 + ((start.mid.x - box.left) / box.width) * spanBefore,
      y: start.view.y0 + ((start.mid.y - box.top) / box.height) * spanBefore * shape,
    };
    const moved = {
      x: ((mid.x - start.mid.x) / box.width) * span,
      y: ((mid.y - start.mid.y) / box.height) * span * shape,
    };
    setTheirs(true);
    setView({
      x0: focusGround.x - (focusGround.x - start.view.x0) * k - moved.x,
      y0: focusGround.y - (focusGround.y - start.view.y0) * k - moved.y,
      span,
    });
  }

  // ── Drawing ───────────────────────────────────────────────────────────────

  // Where the next corner would land: square to the wall before it, and on
  // the grid. The same answer whether it came from a drag or from hovering
  // between taps.
  // Then slid along that direction to line up with a corner already drawn,
  // which is what gets the last side of anything to actually meet the first.
  // The angle lock sets which way the wall goes; this sets how far.
  const aim = useCallback((raw, anchorOverride) => {
    const anchor = anchorOverride || (points.length ? points[points.length - 1] : null);
    if (!anchor) { setGuides([]); return onGrid(raw); }
    const square = snapTo(anchor, raw, { snapM, angleStepDeg, snapAngles });
    // A fixed number of metres would grab from the other side of the paddock
    // when zoomed out, and be unusable when zoomed in. This is about twelve
    // pixels at any zoom.
    const lined = guideSnap(anchor, square, points, { tol: unit * 1.2 });
    setGuides(lined.guides);
    return lined.point;
  }, [points, onGrid, snapM, angleStepDeg, snapAngles, unit]);

  // Would this land on the first corner and close the shape?
  const closesHere = useCallback(at => {
    if (closed || points.length < 3 || !at) return false;
    return Math.hypot(at.x - points[0].x, at.y - points[0].y) < Math.max(0.3, unit * 3);
  }, [closed, points, unit]);

  // `from` is where a drag started. On an empty plan that is the first corner
  // and the release is the second, so one pull draws a whole wall — without
  // it the press was thrown away, the release became a lone corner, and a
  // single line could not be drawn without tapping again.
  function addCorner(at, from) {
    if (closesHere(at)) {
      onChange?.({ points, closed: true, objects: held });
      setDrawing(false);
      setCursor(null);
      return;
    }
    if (!points.length) {
      const started = from && Math.hypot(at.x - from.x, at.y - from.y) >= snapM;
      onChange?.({ points: started ? [from, at] : [at], closed: false, objects: held });
      return;
    }

    // Carrying on in the same direction lengthens the wall rather than adding
    // a corner to the middle of it.
    const last = points[points.length - 1];
    const before = points.length >= 2 ? points[points.length - 2] : null;
    const heading = Math.atan2(at.y - last.y, at.x - last.x);
    if (Math.hypot(at.x - last.x, at.y - last.y) < snapM) return;
    if (before) {
      const was = Math.atan2(last.y - before.y, last.x - before.x);
      if (turnBetween(was, heading) < SAME_RUN_DEGREES) {
        onChange?.({ points: [...points.slice(0, -1), at], closed, objects: held });
        return;
      }
    }
    onChange?.({ points: [...points, at], closed, objects: held });
  }

  function pointerDown(event) {
    if (readOnly || editing !== null) return;
    touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touches.current.size === 2) { startPinch(); return; }
    if (touches.current.size > 2) return;

    const g = toGround(event);
    if (!g) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const startedAt = { x: event.clientX, y: event.clientY };

    if (panning) { setDrag({ kind: 'pan', startedAt, view }); return; }

    // Lining the photo up: a press slides it, and nothing else.
    if (moveBackdrop && backdrop && onBackdropMove) {
      setDrag({ kind: 'backdrop', startedAt, from: g, origin: { x0: backdrop.x0, y0: backdrop.y0 } });
      return;
    }

    // A symbol is on top of everything, so in Select it is what a press
    // lands on first. Draw leaves them alone: a post sits on a corner, and
    // drawing from that corner must still draw.
    if (tool === 'select' && hasMarks) {
      const hit = [...markList].reverse().find(m => markHit(m, g, unit * 1.5));
      if (hit) {
        setPicked(hit.id);
        setDrag({ kind: 'mark', id: hit.id, startedAt, from: g, origin: { x: hit.x, y: hit.y }, to: { x: hit.x, y: hit.y } });
        return;
      }
      setPicked(null);
    }

    // Draw draws. It never quietly picks a corner up instead, which is the
    // thing that cannot be undone by trying again.
    if (tool === 'draw') {
      // Free drawing (Kyle, 29/12/2026). A press on the open end of the line
      // being drawn carries it on; a press anywhere else starts a separate
      // line there, as in ArcSite, rather than a wall being dragged out of
      // the last corner from across the page. A closed shape is finished, so
      // drawing again always starts the next one. Taps that are putting
      // corners down one at a time keep going until Done.
      if (multi && separateLines && points.length) {
        const end = points[points.length - 1];
        const box = boxRef.current?.getBoundingClientRect();
        const reach = Math.max(unit * 2.5, box ? (28 / box.width) * w : 0);
        const onEnd = !closed && Math.hypot(end.x - g.x, end.y - g.y) < reach;
        if (closed || !onEnd) {
          const at = onGrid(g);
          setDrag({ kind: 'draw', anchor: at, to: at, startedAt, fresh: true, chain: !closed && drawing ? end : null });
          return;
        }
      } else if (closed && multi) {
        startNewShape();
        const at = onGrid(g);
        setDrag({ kind: 'draw', anchor: at, to: at, startedAt });
        return;
      }
      setDrag({
        kind: 'draw',
        anchor: points.length ? points[points.length - 1] : onGrid(g),
        to: aim(g),
        startedAt,
      });
      return;
    }

    // Select moves what is already there. Something sitting on the line is
    // picked up before the line is, because it is on top of it.
    const grabObject = held.find(o => {
      const at = pointOnLine(live, closed, o.run, o.atM);
      return at && Math.hypot(at.x - g.x, at.y - g.y) < unit * 2.5;
    });
    if (grabObject) { setDrag({ kind: 'object', id: grabObject.id, startedAt }); return; }

    // A press on a corner picks that corner up to move it — except the open
    // end of the drawing, which is the pen tip.
    // In Select every corner can be moved, the open end included — there is
    // no pen to keep out of the way of.
    const grab = live.findIndex(p => Math.hypot(p.x - g.x, p.y - g.y) < unit * 2.5);
    if (grab >= 0) { setDrag({ kind: 'vertex', index: grab, to: live[grab], startedAt }); return; }

    // Nothing of this shape's under the finger, so a press on one of the
    // others picks that one up to work on instead. It is how you get back to
    // a shape you drew ten minutes ago without hunting through a list.
    const onAnother = others.find(s => nearShape(s, g, unit * 2.5));
    if (onAnother) selectShape(onAnother.id);
  }

  function pointerMove(event) {
    if (touches.current.has(event.pointerId)) {
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (touches.current.size >= 2) { movePinch(); return; }

    const g = toGround(event);
    if (!g) return;

    if (!drag) {
      // Hovering between taps, so the next wall can be seen before it is
      // committed. Only a mouse ever does this; a finger is either down or
      // somewhere else entirely.
      // No line follows the pointer before it is pressed (Kyle, 29/12/2026):
      // a wall is only drawn while it is being drawn.
      return;
    }
    if (drag.kind === 'pan') {
      const box = boxRef.current?.getBoundingClientRect();
      if (!box) return;
      setTheirs(true);
      setView({
        x0: drag.view.x0 - ((event.clientX - drag.startedAt.x) / box.width) * drag.view.span,
        y0: drag.view.y0 - ((event.clientY - drag.startedAt.y) / box.height) * drag.view.span * shape,
        span: drag.view.span,
      });
      return;
    }
    if (drag.kind === 'vertex') { setDrag({ ...drag, to: onGrid(g) }); return; }
    if (drag.kind === 'mark') {
      setDrag({ ...drag, to: onGrid({ x: drag.origin.x + g.x - drag.from.x, y: drag.origin.y + g.y - drag.from.y }) });
      return;
    }
    if (drag.kind === 'backdrop') {
      onBackdropMove?.({ x0: drag.origin.x0 + g.x - drag.from.x, y0: drag.origin.y0 + g.y - drag.from.y }, false);
      return;
    }
    if (drag.kind === 'object') {
      const where = placeOnLine(live, closed, g);
      if (where) {
        onChange?.({
          points, closed,
          objects: held.map(o => (o.id === drag.id ? { ...o, run: where.run, atM: where.atM } : o)),
        });
      }
      return;
    }
    // A separate line is aimed from where it started, not from the end of
    // the one before it.
    setDrag({ ...drag, to: drag.fresh ? aim(g, drag.anchor) : aim(g) });
  }

  function pointerUp(event) {
    touches.current.delete(event.pointerId);
    if (touches.current.size < 2) pinch.current = null;
    if (!drag) return;

    const moved = Math.hypot(
      event.clientX - drag.startedAt.x, event.clientY - drag.startedAt.y);
    const here = toGround(event);
    setDrag(null);
    if (drag.kind === 'mark') {
      if (moved >= TAP_PX) onMarks(markList.map(m => (m.id === drag.id ? { ...m, ...drag.to } : m)));
      return;
    }
    if (drag.kind === 'backdrop') {
      if (here) onBackdropMove?.({ x0: drag.origin.x0 + here.x - drag.from.x, y0: drag.origin.y0 + here.y - drag.from.y }, true);
      return;
    }
    if (drag.kind === 'pan' || drag.kind === 'object') return;
    if (!here) return;

    if (drag.kind === 'vertex') {
      if (moved < TAP_PX) return;
      onChange?.({
        points: points.map((p, i) => (i === drag.index ? onGrid(here) : p)),
        closed, objects: held,
      });
      return;
    }

    // A tap puts a corner down and leaves the pen on the paper. A drag draws
    // the wall in one go. Both end up in the same place; which one somebody
    // uses is whether they are on a phone or a mouse.
    if (drag.fresh) {
      // A tap while corners are being tapped down carries the line on.
      if (moved < TAP_PX && drag.chain) {
        addCorner(aim(here));
        setDrawing(true);
        return;
      }
      // Otherwise it is a separate line: one corner for a tap, a whole wall
      // for a drag.
      const end = aim(here, drag.anchor);
      const long = moved >= TAP_PX && Math.hypot(end.x - drag.anchor.x, end.y - drag.anchor.y) >= snapM;
      startShapeWith(long ? [drag.anchor, end] : [drag.anchor]);
      setDrawing(!long);
      setCursor(null);
      return;
    }
    if (moved < TAP_PX) {
      addCorner(aim(here));
      setDrawing(true);
      setCursor(null);
      return;
    }
    addCorner(snapTo(drag.anchor, here, { snapM, angleStepDeg, snapAngles }), drag.anchor);
    // Dragged walls are each their own stroke when drawing is free, so a tap
    // afterwards starts something new rather than joining on.
    setDrawing(!(multi && separateLines));
  }

  // Finishing a chain, by keyboard or by the button.
  const stopDrawing = useCallback(() => { setDrawing(false); setCursor(null); }, []);
  useEffect(() => {
    if (!drawing) return undefined;
    const key = e => {
      if (e.key === 'Enter' || e.key === 'Escape') stopDrawing();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [drawing, stopDrawing]);

  // ── Measurements ──────────────────────────────────────────────────────────

  const editableUpto = closed ? segs.length - 1 : segs.length;

  function commitLength(i) {
    const metres = parseFloat(typed);
    setEditing(null);
    if (!(metres > 0)) return;
    onChange?.({ points: setSegmentLength(points, i, metres), closed, objects: held });
  }

  const place = p => ({
    left: `${((p.x - view.x0) / w) * 100}%`,
    top: `${((p.y - view.y0) / h) * 100}%`,
  });

  const preview = drag?.kind === 'draw' ? drag.to : (drawing ? cursor : null);
  const previewFrom = drag?.kind === 'draw' ? drag.anchor
    : (points.length ? points[points.length - 1] : null);
  const previewLen = preview && previewFrom
    ? Math.hypot(preview.x - previewFrom.x, preview.y - previewFrom.y) : 0;

  const area = showArea && closed ? areaOf(live) : 0;
  const around = perimeterOf(live, closed);

  function addObject(kind) {
    const spec = PLAN_OBJECTS[kind];
    if (!spec || !segs.length) return;
    // Dropped in the middle of the longest wall, where there is most room for
    // it, and dragged from there to where it really goes.
    const longest = segs.reduce((a, b) => (b.metres > a.metres ? b : a), segs[0]);
    onChange?.({
      points, closed,
      objects: [...held, { id: uid(), kind, run: longest.i, atM: longest.metres / 2, widthM: spec.widthM }],
    });
  }
  function dropObject(id) {
    onChange?.({ points, closed, objects: held.filter(o => o.id !== id) });
  }

  // ── Symbols ───────────────────────────────────────────────────────────────

  const centre = () => ({ x: view.x0 + w / 2, y: view.y0 + h / 2 });
  function addMark(kind, at = centre()) {
    if (!hasMarks || !PLAN_MARKS[kind]) return;
    const m = { id: uid(), kind, ...onGrid(at), rot: 0 };
    onMarks([...markList, m]);
    setPicked(m.id);
    // Straight into Select, so the next thing a finger does is move it.
    setTool('select');
    setDrawing(false);
  }
  function turnMark(id) {
    onMarks(markList.map(m => (m.id === id ? { ...m, rot: ((m.rot || 0) + 90) % 360 } : m)));
  }
  function removeMark(id) {
    onMarks(markList.filter(m => m.id !== id));
    setPicked(null);
  }

  // Carried in from the rail: pressed on a symbol's button and let go over
  // the drawing, where it lands. A tap, without carrying it anywhere, drops
  // it in the middle of what's on screen. Pointer events rather than HTML
  // drag and drop, which a phone doesn't do.
  function startCarry(kind, event) {
    if (readOnly) return;
    event.preventDefault();
    setCarrying({ kind, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY });
  }
  useEffect(() => {
    if (!carrying) return undefined;
    const move = e => setCarrying(c => (c ? { ...c, x: e.clientX, y: e.clientY } : c));
    const up = e => {
      const c = carrying;
      setCarrying(null);
      const box = boxRef.current?.getBoundingClientRect();
      const travelled = Math.hypot(e.clientX - c.startX, e.clientY - c.startY);
      const over = box && e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
      if (travelled < TAP_PX) {
        if (PLAN_OBJECTS[c.kind]) addObject(c.kind); else addMark(c.kind);
        return;
      }
      if (!over) return;
      const g = toGround(e);
      if (PLAN_OBJECTS[c.kind]) {
        // A gate dropped near a line goes on the line where it was let go.
        const where = placeOnLine(live, closed, g);
        if (where) {
          onChange?.({ points, closed, objects: [...held, { id: uid(), kind: c.kind, run: where.run, atM: where.atM, widthM: PLAN_OBJECTS[c.kind].widthM }] });
        }
        return;
      }
      addMark(c.kind, g);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  });

  const shownMarks = drag?.kind === 'mark'
    ? markList.map(m => (m.id === drag.id ? { ...m, ...drag.to } : m))
    : markList;
  const pickedMark = shownMarks.find(m => m.id === picked);

  // ── The rulers ────────────────────────────────────────────────────────────
  //
  // Along the top and down the left, the way a drawing board has them. They
  // are what makes the scale readable without measuring anything: a glance at
  // the top edge says whether this is a three metre deck or a thirty metre
  // boundary, which a bare grid never does.
  //
  // Marked on the grid lines, but not on every one of them — at twenty-five
  // metres a step that is a hundred and sixty labels across the top edge.
  const rulerStep = step * Math.max(1, Math.ceil((w / 12) / step));
  const ticksOn = (from, span) => {
    const out = [];
    const first = Math.ceil(from / rulerStep) * rulerStep;
    const n = Math.floor((from + span - first) / rulerStep);
    for (let k = 0; k <= n && k < 200; k += 1) {
      const at = first + k * rulerStep;
      out.push({ at, pct: ((at - from) / span) * 100 });
    }
    return out;
  };
  const ticksX = ticksOn(view.x0, w);
  const ticksY = ticksOn(view.y0, h);
  // Whole metres read as whole metres; a tenth of a metre grid needs its
  // decimal. Trailing zeroes are noise on a ruler.
  const tickText = m => `${Number(m.toFixed(2))}m`;

  return (
    <div className={fill ? styles.frameFill : styles.frame}>
      <div className={fill ? styles.stageFill : styles.stage}>
        {/* The rulers sit outside the drawing box on purpose: every pointer
            position is worked out from that box's own rectangle, so anything
            inside it that took up room would put every tap out by its width. */}
        <div className={styles.rulerCorner} aria-hidden="true" />
        <div className={styles.rulerTop} aria-hidden="true">
          {ticksX.map(t => (
            <span key={t.at} className={styles.tickX} style={{ left: `${t.pct}%` }}>
              {tickText(t.at)}
            </span>
          ))}
        </div>
        <div className={styles.rulerLeft} aria-hidden="true">
          {ticksY.map(t => (
            <span key={t.at} className={styles.tickY} style={{ top: `${t.pct}%` }}>
              {tickText(t.at)}
            </span>
          ))}
        </div>
      <div
        ref={boxRef}
        className={readOnly ? styles.plan : (panning ? styles.planPan : styles.planLive)}
        style={fill ? undefined : { aspectRatio: `${aspect} / 1` }}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={e => { touches.current.delete(e.pointerId); setDrag(null); }}
        onPointerLeave={() => setCursor(null)}
        onWheel={onWheel}
      >
        <svg
          className={styles.svg}
          viewBox={`${view.x0} ${view.y0} ${w} ${h}`}
          role="img"
          aria-label={points.length
            ? `Plan of ${segs.length} ${segs.length === 1 ? 'wall' : 'walls'}, ${around.toFixed(1)} metres`
            : 'An empty plan'}
        >
          <defs>
            <pattern id={`rpGrid${step}`} width={step} height={step} patternUnits="userSpaceOnUse">
              <path d={`M ${step} 0 L 0 0 0 ${step}`} fill="none"
                stroke="#e2e8f0" strokeWidth={w / 900} />
            </pattern>
          </defs>
          {backdrop?.href && (
            <image href={backdrop.href} x={backdrop.x0} y={backdrop.y0}
              width={backdrop.widthM} height={backdrop.heightM}
              opacity={backdrop.opacity ?? 0.6} preserveAspectRatio="none" data-backdrop="" />
          )}
          <rect x={view.x0} y={view.y0} width={w} height={h} fill={`url(#rpGrid${step})`} />

          {/* The rest of the site, drawn underneath and greyed back so it is
              obvious which outline a press would act on. Pressing one of them
              in Select makes it the one being worked on. */}
          {others.map(s => (
            <g key={s.id} opacity="0.45">
              {s.closed && s.points.length > 2 && (
                <polygon points={s.points.map(p => `${p.x},${p.y}`).join(' ')}
                  fill="#94a3b8" fillOpacity="0.16" stroke="none" />
              )}
              {segmentsOf(s.points, s.closed).map(g => (
                <line key={g.i} x1={g.a.x} y1={g.a.y} x2={g.b.x} y2={g.b.y}
                  stroke="#64748b" strokeWidth={unit * 0.6} strokeLinecap="round" />
              ))}
              {s.points.map((p, i) => (
                <circle key={i} cx={p.x} cy={p.y} r={unit * 0.6}
                  fill="#fff" stroke="#64748b" strokeWidth={unit * 0.22} />
              ))}
            </g>
          ))}

          {/* The ground inside a closed outline, which on a deck is the whole
              point of drawing it. */}
          {closed && live.length > 2 && (
            <polygon
              points={live.map(p => `${p.x},${p.y}`).join(' ')}
              fill={colour} fillOpacity="0.07" stroke="none"
            />
          )}

          {segs.map(s => (
            <line key={s.i} x1={s.a.x} y1={s.a.y} x2={s.b.x} y2={s.b.y}
              stroke={colour} strokeWidth={unit * 0.9} strokeLinecap="round" />
          ))}

          {/* Tagged so a saved drawing can carry what the calculator drew —
              the decking, the posts — and not just the outline. Both are in
              metres, so the marks land in the same places on the file as they
              do on the screen. */}
          <g data-plan-overlay="">
            {overlay?.({ points: live, closed, segs, view, unit, objects: held })}
          </g>

          {/* Gates, doors and windows, drawn where they were dropped: a gap in
              the wall, and the leaf swung out of it where it has one. */}
          {held.map(o => {
            const spec = PLAN_OBJECTS[o.kind] || PLAN_OBJECTS.opening;
            const at = pointOnLine(live, closed, o.run, o.atM);
            if (!at) return null;
            const half = (o.widthM || spec.widthM) / 2;
            const a = { x: at.x - at.ux * half, y: at.y - at.uy * half };
            const b = { x: at.x + at.ux * half, y: at.y + at.uy * half };
            const leaf = { x: a.x + at.uy * half * 2, y: a.y - at.ux * half * 2 };
            return (
              <g key={o.id}>
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                  stroke="#f8fafc" strokeWidth={unit * 1.25} strokeLinecap="butt" />
                {spec.swing && (
                  <line x1={a.x} y1={a.y} x2={leaf.x} y2={leaf.y}
                    stroke={spec.colour} strokeWidth={unit * 0.5}
                    strokeDasharray={`${unit * 0.8} ${unit * 0.6}`} />
                )}
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                  stroke={spec.colour} strokeWidth={unit * 0.45} strokeLinecap="round" />
              </g>
            );
          })}

          {/* Posts, heat pump units and trees, on top of the walls. */}
          {shownMarks.length > 0 && (
            <g data-plan-marks="">
              {shownMarks.map(m => <MarkShape key={m.id} m={m} unit={unit} selected={m.id === picked} />)}
            </g>
          )}

          {/* The wall being drawn, with the grid lines it is running along. */}
          {preview && previewFrom && previewLen > 0 && (
            <g>
              <line x1={previewFrom.x} y1={view.y0} x2={previewFrom.x} y2={view.y0 + h}
                stroke="#bfdbfe" strokeWidth={unit * 0.18} />
              <line x1={view.x0} y1={previewFrom.y} x2={view.x0 + w} y2={previewFrom.y}
                stroke="#bfdbfe" strokeWidth={unit * 0.18} />
              {/* What it has lined itself up with. Drawn back to the corner
                  it matched, so it is obvious why the wall stopped there. */}
              {guides.map((guide, i) => (
                <line key={i}
                  x1={guide.from.x} y1={guide.from.y} x2={preview.x} y2={preview.y}
                  stroke="#16a34a" strokeWidth={unit * 0.22}
                  strokeDasharray={`${unit * 0.9} ${unit * 0.7}`} />
              ))}
              <line x1={previewFrom.x} y1={previewFrom.y} x2={preview.x} y2={preview.y}
                stroke={colour} strokeWidth={unit * 0.9} strokeLinecap="round" opacity="0.55" />
              {closesHere(preview) && (
                <circle cx={points[0].x} cy={points[0].y} r={unit * 2}
                  fill="none" stroke="#16a34a" strokeWidth={unit * 0.4} />
              )}
            </g>
          )}

          {!readOnly && live.map((p, i) => (
            (overlay && drag?.index !== i) ? null : (
              <circle key={i} cx={p.x} cy={p.y} r={unit * (drag?.index === i ? 1.6 : 1)}
                fill={drag?.index === i ? 'none' : '#fff'}
                stroke={drag?.index === i ? '#2563eb' : colour}
                strokeWidth={unit * 0.35} />
            )
          ))}
          {(scaleBar || backdrop?.href) && (() => {
            // A round length about a fifth of the way across: 1, 2 or 5 of a power of ten.
            const want = w / 5;
            const p10 = 10 ** Math.floor(Math.log10(want));
            const len = [1, 2, 5, 10].map(k => k * p10).filter(v => v <= want).pop() || p10;
            const x = view.x0 + w * 0.03; const y = view.y0 + h * 0.95; const t = w / 140;
            const label = len >= 1 ? `${Number(len.toFixed(2))}m` : `${Math.round(len * 1000)}mm`;
            return (
              <g data-testid="scale-bar" pointerEvents="none">
                <rect x={x - t * 2} y={y - t * 5.6} width={len + t * 4} height={t * 8} fill="#fff" fillOpacity="0.85" rx={t} />
                <rect x={x} y={y - t * 1.5} width={len / 2} height={t * 1.5} fill="#0f172a" />
                <rect x={x + len / 2} y={y - t * 1.5} width={len / 2} height={t * 1.5} fill="#fff" stroke="#0f172a" strokeWidth={t / 4} />
                <text x={x} y={y - t * 2.6} fontSize={t * 2.4} fill="#0f172a">0</text>
                <text x={x + len} y={y - t * 2.6} fontSize={t * 2.4} fill="#0f172a" textAnchor="end">{label}</text>
              </g>
            );
          })()}
        </svg>

        {/* ── The measurements, editable where they can be ── */}
        {segs.map(s => {
          const mid = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
          if (editing === s.i) {
            return (
              <div key={s.i} className={styles.chipEdit} style={place(mid)}
                onPointerDown={e => e.stopPropagation()}>
                <input
                  autoFocus
                  // Text rather than a number field, because a number field
                  // will not reliably select its own contents — on iOS it
                  // does not at all, and that is where this is used. The
                  // decimal keypad still comes up, and parseFloat does not
                  // care which kind of input it came from.
                  type="text" inputMode="decimal"
                  aria-label={`Length of wall ${s.i + 1} in metres`}
                  // Picked out the moment it opens, so a measurement is typed
                  // over rather than cleared first. Nobody tapping 12.47m
                  // wants to delete five characters before they can say 12.
                  onFocus={e => e.target.select()}
                  value={typed}
                  onChange={e => setTyped(e.target.value)}
                  onBlur={() => commitLength(s.i)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') commitLength(s.i);
                    if (e.key === 'Escape') setEditing(null);
                  }}
                />
                <span>m</span>
              </div>
            );
          }
          const fixed = readOnly || s.i >= editableUpto;
          return (
            <button
              key={s.i}
              type="button"
              className={fixed ? styles.chipFixed : styles.chip}
              style={place(mid)}
              disabled={fixed}
              title={fixed
                ? 'This one is whatever length closes the shape'
                : 'Tap to type an exact measurement'}
              onPointerDown={e => e.stopPropagation()}
              onClick={() => { setTyped(s.metres.toFixed(2)); setEditing(s.i); }}
            >
              {s.metres.toFixed(2)}m{labelFor ? labelFor(s) : ''}
            </button>
          );
        })}

        {/* Something on the line, with a handle to drag it along and a way to
            take it off again. */}
        {/* The label sits on top of the thing it names, which is also exactly
            where a finger goes to drag it. So the label does not swallow the
            press — it falls through to the plan, which picks the gate up —
            and only the ✕ on the end of it takes the gate off. */}
        {!readOnly && held.map(o => {
          const at = pointOnLine(live, closed, o.run, o.atM);
          if (!at) return null;
          const spec = PLAN_OBJECTS[o.kind] || PLAN_OBJECTS.opening;
          return (
            <div key={o.id} className={styles.objectTag}
              style={{ ...place(at), borderColor: spec.colour, color: spec.colour }}
              title={`${spec.label} — drag it along the line to move it`}
            >
              {spec.label} {(o.widthM || spec.widthM).toFixed(2)}m
              <button type="button" className={styles.objectOff}
                aria-label={`Take the ${spec.label.toLowerCase()} off`}
                onPointerDown={e => e.stopPropagation()}
                onClick={() => dropObject(o.id)}
              >
                ✕
              </button>
            </div>
          );
        })}

        {!readOnly && pickedMark && drag?.kind !== 'mark' && (
          <div className={styles.markTools} style={place(pickedMark)} onPointerDown={e => e.stopPropagation()}>
            <span>{PLAN_MARKS[pickedMark.kind]?.label}</span>
            {pickedMark.kind !== 'tree' && pickedMark.kind !== 'post' && (
              <button type="button" aria-label={`Turn the ${PLAN_MARKS[pickedMark.kind]?.label.toLowerCase()}`}
                onClick={() => turnMark(pickedMark.id)}>⟳</button>
            )}
            <button type="button" aria-label={`Take the ${PLAN_MARKS[pickedMark.kind]?.label.toLowerCase()} off`}
              onClick={() => removeMark(pickedMark.id)}>✕</button>
          </div>
        )}

        {preview && previewFrom && previewLen > 0 && (
          <div className={styles.readout} style={place(preview)}>
            {previewLen.toFixed(2)}m
          </div>
        )}

        {!points.length && !drag && <div className={styles.empty}>{hint}</div>}

        {/* Which outline is being worked on, where a drawing board would have
            its layer. Pressing one of the others on the plan does the same
            thing; this is for the ones sitting on top of each other. */}
        {!readOnly && multi && shapes.length > 0 && (
          <div className={styles.shapeChip}>
            {shapes.map((s, i) => (
              <button type="button" key={s.id}
                className={s.id === activeId ? styles.shapePillOn : styles.shapePill}
                title={s.points.length
                  ? `Shape ${i + 1} — ${perimeterOf(s.points, s.closed).toFixed(1)}m`
                  : `Shape ${i + 1} — nothing drawn on it yet`}
                onPointerDown={e => e.stopPropagation()}
                onClick={() => selectShape(s.id)}>
                {i + 1}
              </button>
            ))}
            <button type="button" className={styles.shapeAdd} title="Start another shape"
              onPointerDown={e => e.stopPropagation()}
              onClick={() => { setTool('draw'); startNewShape(); }}>
              +
            </button>
          </div>
        )}

        {/* What it measures, and the way out of a chain, along the bottom
            where neither covers the drawing. */}
        {!readOnly && (drawing || (showArea && closed && area > 0)) && (
          <div className={styles.status} onPointerDown={e => e.stopPropagation()}>
            {drawing && points.length >= 3 && !closed && (
              <span>Finish on the first corner to close it</span>
            )}
            {showArea && closed && area > 0 && (
              <span>{area.toFixed(1)}m² · {around.toFixed(1)}m round</span>
            )}
            {drawing && (
              <button type="button" onClick={stopDrawing}>Done</button>
            )}
          </div>
        )}

        {/* Zoom, where a thumb can reach it. */}
        {!readOnly && (
          <div className={styles.zoom}>
            <button type="button" onClick={() => zoom(1.4)} title="Closer">+</button>
            <button type="button" onClick={() => zoom(1 / 1.4)} title="Further out">−</button>
            <button type="button" title="Frame what is drawn"
              onClick={() => { setTheirs(false); setView(fitView(allPoints, shape, { minSpan: minSpanM })); }}>
              ⤢
            </button>
          </div>
        )}
      </div>
      </div>

      {carrying && (
        <div className={styles.carryGhost} style={{ left: carrying.x, top: carrying.y }} aria-hidden="true">
          {PLAN_MARKS[carrying.kind]?.label || PLAN_OBJECTS[carrying.kind]?.label}
        </div>
      )}

      {/* ── The rail ──────────────────────────────────────────────────────
          Down the right-hand side, each tool its own labelled button. The
          bar underneath used to hold the same things as a row of word
          buttons that wrapped onto three lines on a phone and pushed the
          drawing off the screen. */}
      {!readOnly && (
        <div className={styles.rail}>
          <div className={styles.railGroup} role="group" aria-label="What a press does">
            {[
              ['select', ICON.select, 'Select', 'Move a corner, or pick another shape', true],
              ['draw', ICON.draw, 'Draw', 'Lay out walls', false],
              ['pan', ICON.move, 'Move', 'Move the plan about', false],
            ].map(([key, path, label, why, filled]) => (
              <button type="button" key={key} title={why}
                aria-pressed={tool === key}
                className={tool === key ? styles.railOn : styles.railBtn}
                onClick={() => { setTool(key); stopDrawing(); }}>
                <Icon path={path} fill={filled} />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {multi && (
            <div className={styles.railGroup} role="group" aria-label="Shapes">
              {/* The whole point of the rewrite: a second outline does not
                  have to start where the first one finished. */}
              <button type="button" className={styles.railBtn}
                title="Start a separate outline somewhere else on the site"
                onClick={() => { setTool('draw'); startNewShape(); }}>
                <Icon path={ICON.shape} />
                <span>New</span>
              </button>
              <button type="button" className={styles.railBtn}
                disabled={points.length < 3}
                title={closed ? 'Open this outline back up' : 'Join the last corner to the first'}
                onClick={() => onChange?.({ points, closed: !closed, objects: held })}>
                <Icon path={ICON.close} />
                <span>{closed ? 'Open' : 'Close'}</span>
              </button>
              <button type="button" className={styles.railBtn}
                disabled={shapes.length < 2 && !points.length}
                title="Take this shape off the drawing"
                onClick={deleteShape}>
                <Icon path={ICON.bin} />
                <span>Delete</span>
              </button>
            </div>
          )}

          {objectKinds.length > 0 && (
            <div className={styles.railGroup} role="group" aria-label="Openings">
              {objectKinds.map(kind => (
                <button type="button" key={kind} className={styles.railBtn}
                  disabled={!segs.length}
                  title={`Drag a ${(PLAN_OBJECTS[kind]?.label || kind).toLowerCase()} onto the line where it goes, or tap to drop one on the longest wall`}
                  onPointerDown={hasMarks ? e => startCarry(kind, e) : undefined}
                  onClick={hasMarks ? undefined : () => addObject(kind)}
                  onKeyDown={hasMarks ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); addObject(kind); } } : undefined}>
                  <Icon path={ICON.opening} />
                  <span>{PLAN_OBJECTS[kind]?.label || kind}</span>
                </button>
              ))}
            </div>
          )}

          {hasMarks && markKinds.length > 0 && (
            <div className={styles.railGroup} role="group" aria-label="Symbols">
              {markKinds.map(kind => (
                <button type="button" key={kind} className={styles.railBtn}
                  title={`Drag a ${(PLAN_MARKS[kind]?.label || kind).toLowerCase()} onto the drawing, or tap to drop one in the middle`}
                  onPointerDown={e => startCarry(kind, e)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); addMark(kind); } }}>
                  <Icon path={ICON[kind] || ICON.post} />
                  <span>{PLAN_MARKS[kind]?.label || kind}</span>
                </button>
              ))}
            </div>
          )}

          <div className={styles.railGroup}>
            <button type="button"
              aria-pressed={snapAngles}
              className={snapAngles ? styles.railOn : styles.railBtn}
              title="Hold walls square to the grid, or let them run at any angle"
              onClick={() => setSnapAngles(v => !v)}>
              <Icon path={ICON.grid} />
              <span>Square</span>
            </button>
            <button type="button" className={styles.railBtn}
              disabled={onUndo ? !canUndo : !points.length}
              title="Undo"
              onClick={() => {
                if (onUndo) { onUndo(); return; }
                if (closed) onChange?.({ points, closed: false, objects: held });
                else onChange?.({ points: points.slice(0, -1), closed: false, objects: held });
              }}>
              <Icon path={ICON.undo} />
              <span>Undo</span>
            </button>
            {/* With shapes there is Delete, which is the same thing said
                better. Without them this is the only way to start again. */}
            {!multi && (
              <button type="button" className={styles.railBtn}
                disabled={!points.length} title="Start this drawing again"
                onClick={() => { stopDrawing(); onChange?.({ points: [], closed: false, objects: [] }); }}>
                <Icon path={ICON.bin} />
                <span>Clear</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
