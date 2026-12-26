// The pictures on the options.
//
// Drawn rather than photographed, and drawn to scale against each other: a
// 1.2m fence is visibly two thirds of an 1.8m one, and the rails on it are
// where the rails actually go. A row of four stock photographs of brown
// fences tells nobody which is which, which is the whole job of the picture.
//
// Pure functions of their props and no state, so they cost nothing to render
// four at a time.

const POST = '#78350f';
const PALING = '#c08b5c';
const PALING_EDGE = '#a9743f';
const RAIL = '#8b5a2b';
const GROUND = '#cbd5e1';

/**
 * A length of fence at a given height, with its rails.
 *
 * Heights are drawn in one shared frame so they can be compared: the box is
 * always 2000mm tall whatever is in it, and a short fence is short.
 */
export function FenceGlyph({ heightMm, rails = 3, cap = false, gap = false, tallestMm = 2000 }) {
  const W = 120, H = 96;
  const groundY = H - 10;
  const scale = (groundY - 6) / tallestMm;
  const top = groundY - heightMm * scale;
  const capH = cap ? 4 : 0;

  // Palings across the face, with a gateway taken out of the middle when one
  // is being shown.
  const palings = [];
  const n = 13;
  const step = W / n;
  for (let i = 0; i < n; i++) {
    const x = i * step;
    if (gap && i >= 5 && i <= 8) continue;
    palings.push(
      <rect key={i} x={x + 0.6} y={top + capH} width={step - 1.2} height={groundY - top - capH}
        fill={PALING} stroke={PALING_EDGE} strokeWidth="0.5" />
    );
  }

  // Rails sit behind the palings, so they are drawn as a hint at the ends
  // where the palings do not reach.
  const railYs = [];
  for (let r = 0; r < rails; r++) {
    railYs.push(top + capH + ((groundY - top - capH) * (r + 0.8)) / (rails + 0.6));
  }

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-hidden="true">
      {railYs.map((y, i) => (
        <rect key={i} x="0" y={y - 1.6} width={W} height="3.2" fill={RAIL} opacity="0.85" />
      ))}
      {palings}
      {cap && <rect x="-1" y={top} width={W + 2} height="4.5" fill={RAIL} />}
      {gap && (
        <>
          <rect x={5 * step} y={top} width={step * 4} height={groundY - top} fill="#f8fafc" />
          <rect x={5 * step - 2.5} y={top - 2} width="5" height={groundY - top + 2} fill={POST} />
          <rect x={9 * step - 2.5} y={top - 2} width="5" height={groundY - top + 2} fill={POST} />
        </>
      )}
      <rect x="2" y={top - 3} width="7" height={groundY - top + 3} fill={POST} />
      <rect x={W - 9} y={top - 3} width="7" height={groundY - top + 3} fill={POST} />
      <rect x="0" y={groundY} width={W} height="3" fill={GROUND} />
    </svg>
  );
}

/** Drawing the line out, versus typing the lengths in. */
export function MeasureGlyph({ kind }) {
  // A drawing already saved on the job (Kyle, 27/12/2026): a sheet with the
  // fence line on it.
  if (kind === 'existing') {
    return (
      <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
        <rect x="22" y="10" width="66" height="78" rx="4" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="2" />
        <rect x="32" y="6" width="66" height="78" rx="4" fill="#fff" stroke="#94a3b8" strokeWidth="2" />
        <path d="M42 66 L62 66 L62 40 L88 40" fill="none" stroke="#78350f" strokeWidth="3.5"
          strokeLinecap="round" strokeLinejoin="round" />
        <rect x="42" y="16" width="30" height="5" rx="2.5" fill="#cbd5e1" />
      </svg>
    );
  }
  if (kind === 'draw') {
    return (
      <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
        <rect x="6" y="6" width="108" height="84" rx="6" fill="#fff" stroke="#e2e8f0" strokeWidth="2" />
        <path d="M22 70 L58 70 L58 32 L96 32" fill="none" stroke="#78350f" strokeWidth="4"
          strokeLinecap="round" strokeLinejoin="round" />
        {[[22, 70], [58, 70], [58, 32], [96, 32]].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r="4.5" fill="#fff" stroke="#78350f" strokeWidth="2.5" />
        ))}
        <circle cx="96" cy="32" r="12" fill="#2563eb" opacity="0.16" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
      <rect x="6" y="6" width="108" height="84" rx="6" fill="#fff" stroke="#e2e8f0" strokeWidth="2" />
      {[26, 46, 66].map((y, i) => (
        <g key={i}>
          <rect x="18" y={y - 9} width="52" height="18" rx="4" fill="#f1f5f9" stroke="#cbd5e1" />
          <rect x="24" y={y - 3} width={[26, 18, 30][i]} height="6" rx="3" fill="#94a3b8" />
          <rect x="78" y={y - 4} width="9" height="8" rx="1.5" fill="#cbd5e1" />
        </g>
      ))}
    </svg>
  );
}

/** How many gateways to leave in it. */
export function GatewayGlyph({ count }) {
  if (!count) return <FenceGlyph heightMm={1800} rails={3} />;
  return <FenceGlyph heightMm={1800} rails={3} gap />;
}

/** The fence styles (Kyle, 27/12/2026): a small elevation of each. */
export function StyleGlyph({ kind }) {
  const frame = <rect x="6" y="6" width="108" height="84" rx="6" fill="#fff" stroke="#e2e8f0" strokeWidth="2" />;
  const ground = <line x1="10" y1="80" x2="110" y2="80" stroke="#94a3b8" strokeWidth="2" />;
  const posts = [18, 60, 102].map(x => <rect key={x} x={x - 3} y="22" width="6" height="58" fill="#475569" />);
  if (kind === 'chain_link') {
    const mesh = [];
    for (let x = 22; x < 100; x += 8) {
      mesh.push(<path key={x} d={`M${x} 30 L${x + 8} 78`} stroke="#94a3b8" strokeWidth="1.2" />);
      mesh.push(<path key={`b${x}`} d={`M${x + 8} 30 L${x} 78`} stroke="#94a3b8" strokeWidth="1.2" />);
    }
    return (
      <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
        {frame}{mesh}<line x1="15" y1="28" x2="105" y2="28" stroke="#475569" strokeWidth="3" />{posts}{ground}
      </svg>
    );
  }
  if (kind === 'composite') {
    return (
      <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
        {frame}
        {[0, 1, 2, 3, 4, 5].map(i => (
          <rect key={i} x="18" y={26 + i * 9} width="84" height="7.5" rx="1" fill={i % 2 ? '#a8a29e' : '#78716c'} />
        ))}
        {posts}{ground}
      </svg>
    );
  }
  // Aluminium: horizontal slats with gaps.
  return (
    <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
      {frame}
      {[0, 1, 2, 3, 4, 5, 6].map(i => (
        <rect key={i} x="18" y={26 + i * 8} width="84" height="4.5" fill="#334155" />
      ))}
      {posts}{ground}
    </svg>
  );
}
