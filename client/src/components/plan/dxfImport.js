// Reading a drawing somebody else measured.
//
// ArcSite scans a room with the phone's LiDAR and gives back a floor plan.
// Its exports are PDF, DWG, DXF and PNG, and DXF is the only one of those
// worth reading: PNG is a picture of measurements rather than measurements,
// PDF buries them in page furniture, and DWG is a closed binary format that
// would cost a megabyte of parser. DXF is plain text, carries real
// coordinates, and says in its own header what unit those coordinates are in.
//
// What comes out of here is the same thing the drawing tool makes by hand —
// outlines of points in metres — so a scanned room lands as a shape like any
// other and the deck and fence calculators work on it without knowing where
// it came from.
//
// Nothing in here touches React or the API. It is the part that has to be
// right, and the part worth checking on paper.

// ── Units ───────────────────────────────────────────────────────────────────

// $INSUNITS, as AutoCAD numbers them. Only the ones a building plan is
// plausibly drawn in are listed; anything else is treated as unknown rather
// than guessed at, because a plan silently read in the wrong unit is a quote
// priced off a room the wrong size.
const UNITS = {
  1:  { name: 'inches',      metres: 0.0254 },
  2:  { name: 'feet',        metres: 0.3048 },
  4:  { name: 'millimetres', metres: 0.001 },
  5:  { name: 'centimetres', metres: 0.01 },
  6:  { name: 'metres',      metres: 1 },
  10: { name: 'yards',       metres: 0.9144 },
  14: { name: 'decimetres',  metres: 0.1 },
};

export const UNIT_CHOICES = [
  { key: 'mm', name: 'millimetres', metres: 0.001 },
  { key: 'cm', name: 'centimetres', metres: 0.01 },
  { key: 'm',  name: 'metres',      metres: 1 },
  { key: 'in', name: 'inches',      metres: 0.0254 },
  { key: 'ft', name: 'feet',        metres: 0.3048 },
];

// ── Reading the file ────────────────────────────────────────────────────────

/**
 * A DXF file is pairs of lines all the way down: a group code, then its
 * value. Everything else about the format is what the codes mean in context.
 *
 * Strict pairing is deliberate. A code line that is not a number means the
 * file is not what it says it is, and carrying on would read every value
 * after it as a code — a drawing that imports, looks plausible and is wrong.
 */
function readPairs(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const raw = lines[i].trim();
    if (raw === '') continue;
    const code = Number(raw);
    if (!Number.isInteger(code)) {
      throw new Error('This file is not readable as DXF.');
    }
    out.push([code, lines[i + 1]]);
  }
  return out;
}

/**
 * Which unit the file says it is drawn in.
 *
 * $INSUNITS is the one that actually names a unit. $MEASUREMENT only says
 * metric or imperial, which is not enough to scale by — so it is read as a
 * hint for what to offer rather than an answer.
 */
function unitsFrom(pairs) {
  let insunits = null;
  let measurement = null;
  for (let i = 0; i < pairs.length; i++) {
    const [code, value] = pairs[i];
    if (code !== 9) continue;
    const next = pairs[i + 1];
    if (!next) continue;
    if (value === '$INSUNITS') insunits = Number(next[1]);
    else if (value === '$MEASUREMENT') measurement = Number(next[1]);
    // The header comes first and is the only place these live, so there is
    // nothing to gain from reading the entities looking for more of them.
    if (value === '$EXTMIN' && insunits !== null) break;
  }
  const known = UNITS[insunits];
  if (known) return { ...known, stated: true };
  // Unstated. Metric is the likelier guess here and the file may have said so
  // much, but it is still a guess, and the caller is told as much so it can
  // put the figure in front of somebody before anything is priced off it.
  return {
    name: measurement === 0 ? 'inches' : 'millimetres',
    metres: measurement === 0 ? 0.0254 : 0.001,
    stated: false,
  };
}

// Flags on a polyline: bit 1 is "this outline closes".
const CLOSED_BIT = 1;

/**
 * Every run of points in the file, in the file's own units and its own
 * y-is-up convention.
 *
 * Three things carry an outline, and a plan can use any of them:
 *   LWPOLYLINE  one entity, all its corners — what a modern export writes
 *   POLYLINE    an older entity whose corners follow as separate VERTEXs
 *   LINE        a single wall, which has to be joined to its neighbours later
 *
 * Everything else is left where it is. Dimensions, their arrowheads, the
 * text, the title block and the north arrow are all drawing *about* the
 * room rather than the room, and pulling them in as walls would be worse
 * than pulling in nothing.
 */
function readEntities(pairs) {
  const paths = [];
  const loose = [];
  const skipped = new Map();

  let i = 0;
  // Walk to the entities. A file may hold several ENTITIES sections (blocks
  // have their own), and taking them all is right: ArcSite may well write the
  // plan inside a block.
  while (i < pairs.length) {
    const [code, value] = pairs[i];
    i++;
    if (code !== 0) continue;

    if (value === 'LWPOLYLINE' || value === 'POLYLINE') {
      const isLw = value === 'LWPOLYLINE';
      const points = [];
      let flags = 0;
      let layer = '';
      let pending = null;

      // Read this entity's own pairs, stopping at whatever starts next.
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i];
        i++;
        if (c === 8) layer = v;
        else if (c === 70) flags = Number(v) || 0;
        else if (isLw && c === 10) {
          if (pending) points.push(pending);
          pending = { x: Number(v), y: 0 };
        } else if (isLw && c === 20 && pending) pending.y = Number(v);
      }
      if (pending) points.push(pending);

      // An old-style POLYLINE keeps its corners outside itself, as VERTEX
      // entities running until SEQEND.
      if (!isLw) {
        while (i < pairs.length) {
          const [c, v] = pairs[i];
          if (c === 0 && v === 'SEQEND') { i++; break; }
          if (c === 0 && v !== 'VERTEX') break;
          if (c === 0) {
            i++;
            const pt = { x: NaN, y: NaN };
            while (i < pairs.length && pairs[i][0] !== 0) {
              const [vc, vv] = pairs[i];
              i++;
              if (vc === 10) pt.x = Number(vv);
              else if (vc === 20) pt.y = Number(vv);
            }
            if (Number.isFinite(pt.x) && Number.isFinite(pt.y)) points.push(pt);
            continue;
          }
          i++;
        }
      }

      const clean = points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
      if (clean.length >= 2) {
        paths.push({ points: clean, closed: (flags & CLOSED_BIT) === CLOSED_BIT, layer });
      }
      continue;
    }

    if (value === 'LINE') {
      const seg = { x1: NaN, y1: NaN, x2: NaN, y2: NaN, layer: '' };
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i];
        i++;
        if (c === 8) seg.layer = v;
        else if (c === 10) seg.x1 = Number(v);
        else if (c === 20) seg.y1 = Number(v);
        else if (c === 11) seg.x2 = Number(v);
        else if (c === 21) seg.y2 = Number(v);
      }
      if ([seg.x1, seg.y1, seg.x2, seg.y2].every(Number.isFinite)) loose.push(seg);
      continue;
    }

    // Worth counting what was passed over, so the screen can say "and 48
    // dimensions and labels were left out" rather than quietly dropping them.
    if (value !== 'SECTION' && value !== 'ENDSEC' && value !== 'EOF'
      && value !== 'SEQEND' && value !== 'VERTEX') {
      skipped.set(value, (skipped.get(value) || 0) + 1);
    }
  }

  return { paths, loose, skipped };
}

// ── Joining loose walls up ──────────────────────────────────────────────────

const key = (x, y, tol) => `${Math.round(x / tol)},${Math.round(y / tol)}`;

/**
 * Single LINEs joined into runs wherever they meet end to end.
 *
 * An export that writes each wall as its own entity is four lines around a
 * room, not a rectangle, and taken one at a time none of them encloses
 * anything — so a room that scanned perfectly would arrive with no area and
 * no calculator able to do a thing with it.
 *
 * Joining stops wherever more than two walls meet, because which way the
 * outline carries on through a T-junction is a question the file does not
 * answer and a guess would put a wall of the house on the end of the deck.
 */
function joinSegments(allSegments, tol) {
  // A segment that starts and finishes in the same place is not a wall, and
  // left in it would count twice at its own corner and make a plain corner
  // look like a junction.
  const segments = allSegments.filter(
    s => Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > tol);
  const ends = new Map();
  const add = (k, idx) => {
    if (!ends.has(k)) ends.set(k, []);
    ends.get(k).push(idx);
  };
  segments.forEach((s, idx) => {
    add(key(s.x1, s.y1, tol), idx);
    add(key(s.x2, s.y2, tol), idx);
  });

  const used = new Set();
  const runs = [];

  // Follow from one end of a segment for as long as exactly one unused
  // segment carries on from where this one stopped.
  const follow = (startIdx, fromTail) => {
    const s = segments[startIdx];
    const chain = fromTail
      ? [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }]
      : [{ x: s.x2, y: s.y2 }, { x: s.x1, y: s.y1 }];
    for (;;) {
      const tip = chain[chain.length - 1];
      // How many walls meet here is a fact about the drawing, so it is counted
      // from all of them and not from the ones still spare. Counting what is
      // left instead makes a junction look like a plain corner as soon as one
      // of its walls has been taken into another run — and then the second run
      // to arrive turns the corner the first one correctly refused to.
      const here = ends.get(key(tip.x, tip.y, tol)) || [];
      if (here.length !== 2) break;
      const nextIdx = here.find(n => !used.has(n));
      if (nextIdx === undefined) break;
      used.add(nextIdx);
      const n = segments[nextIdx];
      const atStart = key(n.x1, n.y1, tol) === key(tip.x, tip.y, tol);
      chain.push(atStart ? { x: n.x2, y: n.y2 } : { x: n.x1, y: n.y1 });
    }
    return chain;
  };

  segments.forEach((s, idx) => {
    if (used.has(idx)) return;
    used.add(idx);
    const forward = follow(idx, true);
    // And the same walk the other way, so a run picked up in its middle still
    // comes out whole. Both walks begin with this segment's own two corners,
    // which is why only what the second one found beyond them is kept: taking
    // its second point as well wrote the starting corner down twice.
    const backward = follow(idx, false);
    const points = [...backward.slice(2).reverse(), ...forward];
    const first = points[0];
    const last = points[points.length - 1];
    const closed = points.length > 2
      && key(first.x, first.y, tol) === key(last.x, last.y, tol);
    runs.push({
      points: closed ? points.slice(0, -1) : points,
      closed,
      layer: s.layer,
    });
  });

  return runs;
}

// ── The whole job ───────────────────────────────────────────────────────────

const lengthOf = (points, closed) => {
  let total = 0;
  const last = closed ? points.length : points.length - 1;
  for (let i = 0; i < last; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
};

const areaOf = points => {
  if (points.length < 3) return 0;
  let twice = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    twice += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twice) / 2;
};

// Anything this short is a tick on a dimension line or an arrowhead, not a
// wall. Half a metre is below any wall worth drawing and well above the
// furniture of a plan.
const MIN_RUN_METRES = 0.5;

/**
 * An ArcSite DXF read as outlines this drawing tool can hold.
 *
 * @param text          the file, as text
 * @param metresPerUnit override the unit the file claims — for a file that
 *                      does not say, or says wrong
 * @returns outlines in metres, biggest first, each with what it measures, so
 *          a person can be shown what was found and pick before any of it
 *          becomes a drawing
 */
export function readArcSiteDxf(text, { metresPerUnit = null } = {}) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new Error('That file is empty.');
  }
  // A DWG, or a DXF saved in AutoCAD's binary flavour, is not text and cannot
  // be read here. Saying which is which saves somebody exporting twice.
  if (text.startsWith('AutoCAD Binary DXF')) {
    throw new Error('That is a binary DXF. Export it again as an ASCII DXF.');
  }
  if (text.slice(0, 2) === 'AC' && !text.includes('SECTION')) {
    throw new Error('That looks like a DWG. Export the drawing as DXF instead.');
  }

  const pairs = readPairs(text);
  const unit = unitsFrom(pairs);
  const scale = metresPerUnit || unit.metres;
  const { paths, loose, skipped } = readEntities(pairs);

  // Into metres, and the right way up. DXF measures y upwards from the
  // bottom of the page; everything here draws it downwards from the top, the
  // way SVG and every screen does — so a plan taken across unflipped arrives
  // as its own reflection, which reads as a plausible room and is the wrong
  // one.
  const toMetres = p => ({ x: p.x * scale, y: -p.y * scale });
  const scaled = [
    ...paths.map(p => ({ ...p, points: p.points.map(toMetres) })),
    ...joinSegments(
      loose.map(s => ({
        x1: s.x1 * scale, y1: -s.y1 * scale,
        x2: s.x2 * scale, y2: -s.y2 * scale,
        layer: s.layer,
      })),
      // Two walls a couple of millimetres apart were meant to meet. Wider
      // than that and corners of different rooms start joining to each other.
      0.002,
    ),
  ];

  const found = scaled
    .map(p => ({
      points: p.points,
      closed: p.closed,
      layer: p.layer || '0',
      metres: lengthOf(p.points, p.closed),
      area: p.closed ? areaOf(p.points) : 0,
    }))
    .filter(p => p.points.length >= 2 && p.metres >= MIN_RUN_METRES)
    // The outline of the room is the biggest thing on the page, so it comes
    // first and is what somebody sees before they have scrolled anywhere.
    .sort((a, b) => (b.area - a.area) || (b.metres - a.metres));

  // Sitting where it was drawn can put a plan a long way from the origin —
  // a site plan may carry survey coordinates — and nothing downstream cares
  // where that was. Moved as one piece, so outlines keep their positions
  // relative to each other: the shed stays off the corner of the house.
  const all = found.flatMap(p => p.points);
  const minX = all.length ? Math.min(...all.map(p => p.x)) : 0;
  const minY = all.length ? Math.min(...all.map(p => p.y)) : 0;
  const tidy = v => Math.round(v * 1e4) / 1e4;

  return {
    unit: { name: unit.name, metres: scale, stated: unit.stated && !metresPerUnit },
    outlines: found.map(p => ({
      ...p,
      points: p.points.map(q => ({ x: tidy(q.x - minX), y: tidy(q.y - minY) })),
    })),
    ignored: [...skipped.entries()]
      .map(([kind, count]) => ({ kind, count }))
      .sort((a, b) => b.count - a.count),
  };
}
