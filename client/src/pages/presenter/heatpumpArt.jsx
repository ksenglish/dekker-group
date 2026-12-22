// The pictures on the heat pump calculator's options.
//
// Drawn rather than photographed, and drawn to scale against each other: a
// 3.0m stud is visibly taller than a 2.1m one, and the wall bracket has the
// unit off the ground where the polyslab has it on it. Four stock photographs
// of white boxes on walls tell nobody which is which, which is the whole job
// of the picture.
//
// Pure functions of their props and no state, so they cost nothing to render
// four at a time.

const WALL = '#cbd5e1';
const GROUND = '#94a3b8';
const UNIT = '#f8fafc';
const UNIT_EDGE = '#64748b';
const PIPE = '#94a3b8';
const WARM = '#f59e0b';
const COLD = '#60a5fa';
const BRACKET = '#475569';
const SLAB = '#a8a29e';

const W = 120, H = 96;

/** A room at a given stud height, with the unit on the wall. */
export function RoomGlyph({ heightM = 2.4, tallestM = 3.0 }) {
  const floorY = H - 12;
  const scale = (floorY - 10) / tallestM;
  const ceilY = floorY - heightM * scale;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
      {/* The room, in section. The ceiling moves; the floor does not. */}
      <rect x="14" y={ceilY} width="92" height={floorY - ceilY} fill="#f8fafc" stroke={WALL} strokeWidth="2" />
      <line x1="14" y1={floorY} x2="106" y2={floorY} stroke={GROUND} strokeWidth="3" />

      {/* The highwall unit, up under the ceiling where it goes. */}
      <rect x="22" y={ceilY + 5} width="30" height="9" rx="2.5"
        fill={UNIT} stroke={UNIT_EDGE} strokeWidth="1.2" />
      <line x1="25" y1={ceilY + 11.5} x2="49" y2={ceilY + 11.5} stroke={UNIT_EDGE} strokeWidth="0.8" />

      {/* What it is blowing out. */}
      <path d={`M 37 ${ceilY + 17} q 10 6 20 4`} fill="none" stroke={WARM} strokeWidth="1.6" strokeLinecap="round" opacity="0.8" />
      <path d={`M 37 ${ceilY + 22} q 14 8 28 5`} fill="none" stroke={WARM} strokeWidth="1.4" strokeLinecap="round" opacity="0.55" />

      {/* The stud, dimensioned, because that is the thing being chosen. As
          many decimal places as the height actually has: a card reading 2.55m
          with 2.5m drawn beside it is two different answers. */}
      <line x1="98" y1={ceilY} x2="98" y2={floorY} stroke={UNIT_EDGE} strokeWidth="0.9"
        markerStart="url(#hpTick)" markerEnd="url(#hpTick)" />
      <text x="94" y={(ceilY + floorY) / 2 + 3} textAnchor="end"
        fontSize="11" fill={UNIT_EDGE} fontWeight="600">{Math.round(heightM * 100) / 100}m</text>

      <defs>
        <marker id="hpTick" markerWidth="5" markerHeight="5" refX="2.5" refY="2.5" orient="auto">
          <line x1="0" y1="2.5" x2="5" y2="2.5" stroke={UNIT_EDGE} strokeWidth="1.2" />
        </marker>
      </defs>
    </svg>
  );
}

/** How well the room holds its heat — drawn as how much of it leaves. */
export function InsulationGlyph({ kind = 'average' }) {
  const floorY = H - 12;
  // Arrows leaving the wall: a well insulated room loses one, a draughty one
  // loses them everywhere.
  const leaks = { good: 1, average: 3, poor: 6 }[kind] ?? 3;
  const thickness = { good: 6, average: 3.5, poor: 1.5 }[kind] ?? 3.5;

  const arrows = [];
  for (let i = 0; i < leaks; i++) {
    const y = 22 + i * ((floorY - 34) / Math.max(1, leaks - 1 || 1));
    arrows.push(
      <path key={i} d={`M 76 ${y} l 16 0 m -5 -4 l 5 4 l -5 4`}
        fill="none" stroke={COLD} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
        opacity={0.45 + 0.1 * i} />
    );
  }

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
      <rect x="16" y="14" width="60" height={floorY - 14} fill="#fffbeb" stroke={WALL} strokeWidth="1.5" />
      {/* The insulation itself, drawn as how thick it is. */}
      <rect x={76 - thickness} y="14" width={thickness} height={floorY - 14}
        fill={kind === 'poor' ? '#fecaca' : '#fde68a'} stroke="none" />
      <line x1="16" y1={floorY} x2="100" y2={floorY} stroke={GROUND} strokeWidth="3" />
      {arrows}
    </svg>
  );
}

/** What the outdoor unit stands on or hangs off. */
export function MountGlyph({ kind = 'ground' }) {
  const groundY = H - 14;
  // The unit sits at a different height for each, which is the whole point of
  // the picture: a wall bracket has it up the wall, a roof bracket has it on
  // a roof, and the other two have it on the deck.
  const box = (y) => (
    <g>
      <rect x="40" y={y} width="44" height="26" rx="3"
        fill={UNIT} stroke={UNIT_EDGE} strokeWidth="1.4" />
      <circle cx="62" cy={y + 13} r="8.5" fill="none" stroke={UNIT_EDGE} strokeWidth="1.1" />
      <path d={`M 62 ${y + 4.5} a 8.5 8.5 0 0 1 7.4 12.7`} fill="none" stroke={PIPE} strokeWidth="1.6" strokeLinecap="round" />
      <path d={`M 62 ${y + 21.5} a 8.5 8.5 0 0 1 -7.4 -12.7`} fill="none" stroke={PIPE} strokeWidth="1.6" strokeLinecap="round" />
    </g>
  );

  if (kind === 'wall') {
    const y = 24;
    return (
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
        <rect x="8" y="6" width="16" height={groundY - 6} fill={WALL} />
        <line x1="4" y1={groundY} x2="112" y2={groundY} stroke={GROUND} strokeWidth="3" />
        {/* The bracket, cantilevered off the wall with its brace. */}
        <path d={`M 24 ${y + 26} L 84 ${y + 26}`} stroke={BRACKET} strokeWidth="3" strokeLinecap="round" />
        <path d={`M 26 ${y + 26} L 26 ${y + 44} L 24 ${y + 44}`} fill="none" stroke={BRACKET} strokeWidth="2" />
        <path d={`M 24 ${y + 44} L 48 ${y + 26}`} stroke={BRACKET} strokeWidth="2" />
        {box(y)}
      </svg>
    );
  }

  if (kind === 'roof') {
    return (
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
        {/* A low-pitch roof, with the unit levelled up on its frame. */}
        <path d={`M 4 ${groundY} L 60 ${groundY - 22} L 116 ${groundY}`}
          fill="#e2e8f0" stroke={GROUND} strokeWidth="2" strokeLinejoin="round" />
        <path d="M 40 60 L 84 60" stroke={BRACKET} strokeWidth="3" strokeLinecap="round" />
        <path d="M 44 60 L 44 70" stroke={BRACKET} strokeWidth="2" />
        <path d="M 80 60 L 80 66" stroke={BRACKET} strokeWidth="2" />
        {box(34)}
      </svg>
    );
  }

  if (kind === 'polyslab') {
    return (
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
        <line x1="4" y1={groundY} x2="116" y2={groundY} stroke={GROUND} strokeWidth="3" />
        {/* The moulded base, proud of the ground. */}
        <rect x="32" y={groundY - 10} width="60" height="10" rx="2" fill={SLAB} stroke={UNIT_EDGE} strokeWidth="1" />
        <line x1="38" y1={groundY - 5} x2="86" y2={groundY - 5} stroke="#78716c" strokeWidth="0.8" />
        {box(groundY - 36)}
      </svg>
    );
  }

  // Concrete or pavers: already there, so the unit is on its feet on it.
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
      <line x1="4" y1={groundY} x2="116" y2={groundY} stroke={GROUND} strokeWidth="3" />
      <rect x="20" y={groundY - 6} width="84" height="6" fill="#d6d3d1" stroke={GROUND} strokeWidth="0.8" />
      <line x1="48" y1={groundY - 6} x2="48" y2={groundY} stroke={GROUND} strokeWidth="0.8" />
      <line x1="76" y1={groundY - 6} x2="76" y2={groundY} stroke={GROUND} strokeWidth="0.8" />
      {/* Feet. */}
      <rect x="42" y={groundY - 12} width="6" height="6" fill={BRACKET} />
      <rect x="76" y={groundY - 12} width="6" height="6" fill={BRACKET} />
      {box(groundY - 38)}
    </svg>
  );
}

/** How far the outdoor unit is from the indoor one. */
export function UnitGlyph({ kind = 'backToBack' }) {
  const groundY = H - 14;

  if (kind === 'run') {
    return (
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
        {/* Two walls with a corner between them, and the pipe going round it. */}
        <rect x="10" y="12" width="40" height={groundY - 12} fill="#f1f5f9" stroke={WALL} strokeWidth="1.5" />
        <line x1="4" y1={groundY} x2="116" y2={groundY} stroke={GROUND} strokeWidth="3" />
        <rect x="16" y="20" width="26" height="8" rx="2" fill={UNIT} stroke={UNIT_EDGE} strokeWidth="1.1" />
        {/* The run: down the wall, along, and up into the unit. */}
        <path d={`M 29 28 L 29 ${groundY - 30} L 88 ${groundY - 30}`}
          fill="none" stroke={PIPE} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"
          strokeDasharray="5 3" />
        <rect x="74" y={groundY - 24} width="32" height="20" rx="2.5"
          fill={UNIT} stroke={UNIT_EDGE} strokeWidth="1.3" />
        <circle cx="90" cy={groundY - 14} r="6.5" fill="none" stroke={UNIT_EDGE} strokeWidth="1" />
      </svg>
    );
  }

  // Back to back: one wall, straight through it.
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
      <rect x="54" y="10" width="12" height={groundY - 10} fill={WALL} />
      <line x1="4" y1={groundY} x2="116" y2={groundY} stroke={GROUND} strokeWidth="3" />
      {/* Indoor, high on the wall. */}
      <rect x="22" y="22" width="30" height="9" rx="2.5" fill={UNIT} stroke={UNIT_EDGE} strokeWidth="1.2" />
      {/* Outdoor, on the other side of that same wall. */}
      <rect x="68" y="28" width="34" height="22" rx="2.5" fill={UNIT} stroke={UNIT_EDGE} strokeWidth="1.3" />
      <circle cx="85" cy="39" r="7" fill="none" stroke={UNIT_EDGE} strokeWidth="1" />
      {/* Straight through, which is what makes it back to back. */}
      <path d="M 50 33 L 70 33" stroke={PIPE} strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

/**
 * What a range covers, and whether this room is inside it.
 *
 * On the brand and series questions, where there is nothing to draw: four
 * white boxes on a wall look identical, and a picture that tells you nothing
 * is worse than none. The bar is the kW the range goes from and to, with a
 * mark where the room being quoted falls — so a range that cannot do the job
 * says so before it is chosen rather than two questions later.
 */
export function SpanGlyph({ minKw, maxKw, needKw = 0, floorKw = 0, ceilKw = 1, compact = false }) {
  const x0 = 12, x1 = W - 12;
  const y = 52;
  const at = kw => {
    const span = Math.max(0.001, ceilKw - floorKw);
    return x0 + ((Math.min(ceilKw, Math.max(floorKw, kw)) - floorKw) / span) * (x1 - x0);
  };
  const covers = needKw > 0 && needKw >= minKw && needKw <= maxKw;

  return (
    // Cropped to the band the bar and its labels actually occupy, for a card
    // where the bar is a footnote under a logo rather than the whole picture.
    <svg viewBox={compact ? `0 26 ${W} 52` : `0 0 ${W} ${H}`} role="img" aria-hidden="true">
      {/* Everything on offer, faint, so each range is seen against the rest. */}
      <line x1={x0} y1={y} x2={x1} y2={y} stroke="#e2e8f0" strokeWidth="5" strokeLinecap="round" />
      {/* This range. */}
      <line x1={at(minKw)} y1={y} x2={at(maxKw)} y2={y}
        stroke={covers || needKw <= 0 ? '#16a34a' : '#cbd5e1'} strokeWidth="5" strokeLinecap="round" />
      <text x={at(minKw)} y={y - 11} fontSize="10.5" fill={UNIT_EDGE} fontWeight="600">
        {minKw.toFixed(1)}
      </text>
      <text x={at(maxKw)} y={y - 11} textAnchor="end" fontSize="10.5" fill={UNIT_EDGE} fontWeight="600">
        {maxKw.toFixed(1)}kW
      </text>
      {/* Where this room sits. */}
      {needKw > 0 && (
        <g>
          <line x1={at(needKw)} y1={y - 7} x2={at(needKw)} y2={y + 7}
            stroke={covers ? '#0f172a' : '#b45309'} strokeWidth="2" />
          <text x={at(needKw)} y={y + 20} textAnchor="middle" fontSize="10"
            fill={covers ? '#0f172a' : '#b45309'} fontWeight="600">
            {needKw.toFixed(1)}
          </text>
        </g>
      )}
    </svg>
  );
}

/** Where the condensate goes: away on its own, or lifted by a pump. */
export function DrainGlyph({ pump = false }) {
  const floorY = H - 14;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
      <rect x="18" y="18" width="34" height="10" rx="2.5"
        fill={UNIT} stroke={UNIT_EDGE} strokeWidth="1.2" />
      <line x1="6" y1={floorY} x2="114" y2={floorY} stroke={GROUND} strokeWidth="3" />
      {pump ? (
        <g>
          {/* Up first, then away: the lift is the reason there is a pump. */}
          <path d={`M 35 28 L 35 40 L 86 40 L 86 ${floorY - 4}`}
            fill="none" stroke={COLD} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="28" y="30" width="14" height="10" rx="2" fill="#dbeafe" stroke={COLD} strokeWidth="1.3" />
          <path d="M 35 36 l 0 -9 m -3.5 3.5 l 3.5 -3.5 l 3.5 3.5"
            fill="none" stroke={COLD} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      ) : (
        // Straight down and out, which needs nothing but a fall.
        <path d={`M 35 28 L 35 ${floorY - 20} L 92 ${floorY - 4}`}
          fill="none" stroke={COLD} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

/** How many turns the trunking makes on its way to the outdoor unit. */
export function CornerGlyph({ bends = 0 }) {
  const floorY = H - 14;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
      <rect x="14" y="18" width="30" height="9" rx="2.5"
        fill={UNIT} stroke={UNIT_EDGE} strokeWidth="1.2" />
      <line x1="6" y1={floorY} x2="114" y2={floorY} stroke={GROUND} strokeWidth="3" />
      {bends > 0 ? (
        <g>
          <path d={`M 29 27 L 29 44 L 72 44 L 72 ${floorY - 22}`}
            fill="none" stroke={PIPE} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          {/* The turns themselves, marked so they can be counted. */}
          <circle cx="29" cy="44" r="5" fill="none" stroke={WARM} strokeWidth="2" />
          <circle cx="72" cy="44" r="5" fill="none" stroke={WARM} strokeWidth="2" />
        </g>
      ) : (
        <path d={`M 29 27 L 29 ${floorY - 22}`}
          fill="none" stroke={PIPE} strokeWidth="4" strokeLinecap="round" />
      )}
      <rect x="56" y={floorY - 22} width="32" height="20" rx="2.5"
        fill={UNIT} stroke={UNIT_EDGE} strokeWidth="1.3" />
      <circle cx="72" cy={floorY - 12} r="6.5" fill="none" stroke={UNIT_EDGE} strokeWidth="1" />
    </svg>
  );
}
