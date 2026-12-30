// The retaining wall's technical drawing (Kyle, 30/12/2026): one A4
// landscape sheet in the same style as the fence and deck drawings. The
// elevation along the top, the section through the wall below it (post,
// rails, filter cloth, coil drain, drainage metal and topsoil), the
// schedule, notes and the title block.
//
// Kyle, 31/12/2026: every run is drawn, in a plan from above and an
// elevation with the runs unfolded at the corners, each at its own heights,
// and the top cap where there is one.

import { heightWords } from './retainingWall';

export const W = 1400;
export const H = 990;
const INK = '#111827';
const MUTED = '#64748b';
const TIMBER = '#8b5e34';
const RAIL = '#c8a27a';
const SOIL = '#a16207';
const METAL = '#9ca3af';
const AMBER = '#b45309';

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = v => Math.round(v * 10) / 10;
const text = (x, y, s, { size = 12, weight = 'normal', fill = INK, anchor = 'start' } = {}) =>
  `<text x="${n(x)}" y="${n(y)}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;
// A stroke in `extra` takes the place of the ink one.
const ink = extra => (/(^|\s)stroke="/.test(extra) ? '' : `stroke="${INK}" `);
const rect = (x, y, w, h, fill = 'none', extra = '') =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(Math.max(0, w))}" height="${n(Math.max(0, h))}" fill="${fill}" ${ink(extra)}${extra}/>`;
const line = (x1, y1, x2, y2, extra = '') =>
  `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" ${ink(extra)}${extra}/>`;

function viewTitle(x, y, title, sub) {
  return text(x, y, title, { size: 14, weight: 'bold' }) + (sub ? text(x, y + 16, sub, { size: 11, fill: MUTED }) : '');
}

/** A dimension line with ticks and its figure. Horizontal or vertical. */
function dim(x1, y1, x2, y2, label, side = 'above') {
  const out = [line(x1, y1, x2, y2, 'stroke-width="0.8"')];
  const tick = (x, y) => line(x - 4, y + 4, x + 4, y - 4, 'stroke-width="0.8"');
  out.push(tick(x1, y1), tick(x2, y2));
  if (y1 === y2) {
    out.push(text((x1 + x2) / 2, side === 'above' ? y1 - 5 : y1 + 14, label, { size: 11, anchor: 'middle' }));
  } else {
    const mx = x1; const my = (y1 + y2) / 2;
    out.push(`<text x="${n(mx - 6)}" y="${n(my)}" font-family="Helvetica, Arial, sans-serif" font-size="11" fill="${INK}" text-anchor="middle" transform="rotate(-90 ${n(mx - 6)} ${n(my)})">${esc(label)}</text>`);
  }
  return out.join('');
}

const hatch = id => `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="${SOIL}" stroke-width="1" opacity="0.45"/></pattern>`;
const dots = id => `<pattern id="${id}" width="7" height="7" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.3" fill="#6b7280"/><circle cx="5.5" cy="5" r="1" fill="#6b7280"/></pattern>`;

/**
 * Where each run lies on the ground, in metres: from the drawing it was
 * drawn on, or, typed in, each run turning a right angle from the last
 * (so three runs make a U: a return, the wall, a return).
 */
export function runGeometry(take, lines = null) {
  const out = [];
  if (Array.isArray(lines) && lines.length) {
    for (const pts of lines) {
      for (let i = 1; i < pts.length; i++) out.push({ a: pts[i - 1], b: pts[i] });
    }
    if (out.length === take.runs.length) return out;
    out.length = 0;
  }
  let at = { x: 0, y: 0 }; let dir = 0; let lineNo = null; let offset = 0;
  const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  for (const r of take.runs) {
    if (lineNo !== null && r.line !== lineNo) { offset += 4; at = { x: 0, y: offset + 8 }; dir = 0; }
    else if (lineNo !== null) dir = (dir + 1) % 4;
    lineNo = r.line;
    const [dx, dy] = dirs[dir];
    const b = { x: at.x + dx * r.lengthM, y: at.y + dy * r.lengthM };
    out.push({ a: at, b });
    at = b;
  }
  // Typed: the first run is the return, so turn the U the right way up.
  return out;
}

/** The runs from above, each named, with its length and its heights. */
function planView(take, geo, bx, by, bw, bh) {
  const parts = [];
  const xs = geo.flatMap(g => [g.a.x, g.b.x]); const ys = geo.flatMap(g => [g.a.y, g.b.y]);
  const minX = Math.min(...xs); const maxX = Math.max(...xs); const minY = Math.min(...ys); const maxY = Math.max(...ys);
  const s = Math.min((bw - 120) / Math.max(1, maxX - minX), (bh - 70) / Math.max(1, maxY - minY));
  const ox = bx + (bw - (maxX - minX) * s) / 2 - minX * s;
  const oy = by + 30 + (bh - 70 - (maxY - minY) * s) / 2 - minY * s;
  const P = p => ({ x: ox + p.x * s, y: oy + p.y * s });
  take.runs.forEach((r, i) => {
    const g = geo[i]; if (!g) return;
    const a = P(g.a); const b = P(g.b);
    parts.push(line(a.x, a.y, b.x, b.y, `stroke="${TIMBER}" stroke-width="5" stroke-linecap="round"`));
    // Posts along it.
    for (let t = 0; t <= r.bays.length; t++) {
      const f = t / r.bays.length;
      parts.push(`<circle cx="${n(a.x + (b.x - a.x) * f)}" cy="${n(a.y + (b.y - a.y) * f)}" r="3.2" fill="${INK}"/>`);
    }
    const mx = (a.x + b.x) / 2; const my = (a.y + b.y) / 2;
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    // Labels on the side away from the middle of the drawing.
    let nx = -(b.y - a.y) / len; let ny = (b.x - a.x) / len;
    const cx = ox + ((minX + maxX) / 2) * s; const cy = oy + ((minY + maxY) / 2) * s;
    if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; }
    const lx = mx + nx * 22; const ly = my + ny * 22;
    const anchor = Math.abs(nx) > 0.6 ? (nx > 0 ? 'start' : 'end') : 'middle';
    parts.push(text(lx, ly - 2, `Run ${r.n}: ${r.lengthM}m`, { size: 11.5, weight: 'bold', anchor }));
    parts.push(text(lx, ly + 12, heightWords(r.startMm, r.endMm), { size: 10.5, fill: MUTED, anchor }));
  });
  return parts.join('');
}

/**
 * Every run seen from the low side, laid end to end (unfolded at the
 * corners), at one scale both ways: posts, rails, the cap, the heights at
 * each end and the depth in the ground.
 */
function elevationView(take, bx, by, bw, bh) {
  const parts = [];
  const R = take.spec.rules;
  const total = take.runs.reduce((t, r) => t + r.lengthMm, 0);
  const deepest = Math.max(...take.posts.list.map(p => p.embedMm || 0));
  const capT = take.cap ? Math.max(...take.runs.map(r => r.cap?.thickMm || 0)) : 0;
  const tall = take.maxMm + capT + deepest;
  const s = Math.min((bw - 80) / total, (bh - 60) / tall);
  const x0 = bx + 40 + (bw - 80 - total * s) / 2;
  const ground = by + 22 + (take.maxMm + capT) * s;
  parts.push(line(bx, ground, bx + bw, ground, `stroke="${SOIL}" stroke-width="2"`));
  let at = x0;
  for (const [i, r] of take.runs.entries()) {
    const prev = take.runs[i - 1]; const next = take.runs[i + 1];
    const w = r.lengthMm * s;
    const yAt = f => ground - (r.startMm + (r.endMm - r.startMm) * f) * s;
    // Rails: the face, clipped to the run's top line.
    const id = `rwrun${r.n}`;
    parts.push(`<clipPath id="${id}"><path d="M${n(at)} ${n(ground)} L${n(at)} ${n(yAt(0))} L${n(at + w)} ${n(yAt(1))} L${n(at + w)} ${n(ground)} Z"/></clipPath>`);
    parts.push(`<g clip-path="url(#${id})">`);
    for (let k = 0; k < r.courses; k++) {
      parts.push(rect(at, ground - (k + 1) * R.railDepthMm * s, w, R.railDepthMm * s, RAIL, `stroke-width="${R.railDepthMm * s > 4 ? 0.6 : 0.3}"`));
    }
    parts.push('</g>');
    // The cap along the top.
    if (take.cap && r.cap) {
      const t = r.cap.thickMm * s;
      parts.push(`<path d="M${n(at)} ${n(yAt(0))} L${n(at + w)} ${n(yAt(1))} L${n(at + w)} ${n(yAt(1) - t)} L${n(at)} ${n(yAt(0) - t)} Z" fill="#6b4423" stroke="${INK}" stroke-width="0.6"/>`);
    }
    // Posts, each as tall as the wall where it stands.
    r.posts.forEach((p, t) => {
      const x = at + (t / r.bays.length) * w;
      const pw = Math.max(3, p.post.sizeMm * s);
      parts.push(rect(x - pw / 2, ground - p.heightMm * s, pw, p.heightMm * s, TIMBER, 'stroke-width="0.6"'));
      parts.push(rect(x - pw / 2, ground, pw, p.embedMm * s, 'none', 'stroke-width="0.6" stroke-dasharray="3 3"'));
    });
    // Corners, the run's name, its length and end heights.
    parts.push(line(at, ground + 4, at, ground + deepest * s + 6, `stroke="${MUTED}" stroke-width="0.8" stroke-dasharray="2 3"`));
    parts.push(dim(at, ground + deepest * s + 22, at + w, ground + deepest * s + 22, `Run ${r.n}: ${r.lengthMm}`, 'below'));
    // Each end's height, once: a corner where both runs match is one figure.
    const shared = prev && prev.line === r.line && prev.endMm === r.startMm;
    if (!shared) parts.push(text(at + 4, yAt(0) - capT * s - 6, `${r.startMm}`, { size: 10.5, fill: MUTED }));
    else parts.push(text(at, yAt(0) - capT * s - 6, `${r.startMm}`, { size: 10.5, fill: MUTED, anchor: 'middle' }));
    const nextShares = next && next.line === r.line && next.startMm === r.endMm;
    if (!nextShares) parts.push(text(at + w - 4, yAt(1) - capT * s - 6, `${r.endMm}`, { size: 10.5, fill: MUTED, anchor: 'end' }));
    at += w;
  }
  parts.push(line(at, ground + 4, at, ground + deepest * s + 6, `stroke="${MUTED}" stroke-width="0.8" stroke-dasharray="2 3"`));
  if (take.runs.length > 1) parts.push(text(x0, by + 8, 'Runs unfolded at the corners, left to right in order', { size: 10, fill: MUTED }));
  parts.push(text(at + 8, ground - 4, 'Ground', { size: 10.5, fill: SOIL }));
  return parts.join('');
}

/** A cut through the wall, the retained side to the right. */
function section(take, x, y, boxW, boxH) {
  const parts = [];
  const R = take.spec.rules;
  // At the tallest post.
  const P = take.tallest;
  const heightMm = P.heightMm;
  const embed = P.embedMm;
  const run = take.runs.find(r => r.n === P.run) || take.runs[0];
  const cap = take.cap ? run.cap : null;
  const capT = cap ? cap.thickMm : 0;
  const drainDepth = take.drainage.depthMm;
  const metalHeightMm = Math.max(0, heightMm - R.railDepthMm);
  const s = Math.min((boxH - 70) / (heightMm + capT + embed), (boxW - 330) / (Math.max(P.post.sizeMm + R.railThickMm, cap?.widthMm || 0) + drainDepth + 500));
  const ground = y + 20 + (heightMm + capT) * s;
  const postW = P.post.sizeMm * s;
  const px = x + 120;
  const railX = px + postW;
  const railW = R.railThickMm * s;
  const clothX = railX + railW;
  const drainW = drainDepth * s;
  const backX = clothX + drainW;
  const top = ground - heightMm * s;
  const metalTop = ground - metalHeightMm * s;
  const soilTop = top;
  const right = backX + 120;

  parts.push(`<defs>${hatch('rwsoil')}${dots('rwmetal')}<clipPath id="rwclip"><rect x="${n(x - 10)}" y="${n(y - 22)}" width="${n(boxW + 20)}" height="${n(boxH + 22)}"/></clipPath></defs><g clip-path="url(#rwclip)">`);
  // Ground in front (low side) and the retained earth behind.
  parts.push(`<rect x="${n(x)}" y="${n(ground)}" width="${n(px - x)}" height="${n(embed * s + 40)}" fill="url(#rwsoil)"/>`);
  parts.push(line(x, ground, px, ground, `stroke="${SOIL}" stroke-width="2"`));
  parts.push(`<rect x="${n(backX)}" y="${n(soilTop)}" width="${n(right - backX)}" height="${n(ground - soilTop + embed * s + 40)}" fill="url(#rwsoil)"/>`);
  parts.push(`<rect x="${n(px + postW)}" y="${n(ground)}" width="${n(right - px - postW)}" height="${n(embed * s + 40)}" fill="url(#rwsoil)"/>`);
  parts.push(line(backX, soilTop, right, soilTop, `stroke="${SOIL}" stroke-width="2"`));
  // Concrete round the post below ground.
  parts.push(rect(px - 14, ground, postW + 28, embed * s, '#e5e7eb', 'stroke-width="0.8"'));
  // Drainage metal behind the rails, up to the underside of the top rail; topsoil over it.
  parts.push(`<rect x="${n(clothX)}" y="${n(metalTop)}" width="${n(drainW)}" height="${n(ground - metalTop)}" fill="${METAL}" opacity="0.35"/>`);
  parts.push(`<rect x="${n(clothX)}" y="${n(metalTop)}" width="${n(drainW)}" height="${n(ground - metalTop)}" fill="url(#rwmetal)" stroke="${INK}" stroke-width="0.6"/>`);
  parts.push(rect(clothX, top, drainW, metalTop - top, '#7c5a2b', 'stroke-width="0.6" fill-opacity="0.55"'));
  // Post, and rails on its back face.
  parts.push(rect(px, top, postW, heightMm * s + embed * s, TIMBER, 'stroke-width="1"'));
  const courses = Math.ceil(heightMm / R.railDepthMm - 1e-9);
  for (let i = 0; i < courses; i++) {
    const yb = ground - i * R.railDepthMm * s;
    const yt = Math.max(top, ground - (i + 1) * R.railDepthMm * s);
    parts.push(rect(railX, yt, railW, yb - yt, RAIL, 'stroke-width="0.8"'));
  }
  // The cap, over the post and the rail behind it.
  if (cap) {
    const cw = cap.widthMm * s;
    parts.push(rect(px - (cw - postW - railW) / 2, top - capT * s, cw, capT * s, '#6b4423', 'stroke-width="1"'));
  }
  // Filter cloth: up the back of the rails and under the metal.
  parts.push(`<path d="M${n(clothX + 1.5)} ${n(top)} L${n(clothX + 1.5)} ${n(ground + 2)} L${n(backX)} ${n(ground + 2)}" fill="none" stroke="#1d4ed8" stroke-width="2" stroke-dasharray="6 3"/>`);
  // Coil drain at the bottom.
  const dr = Math.max(6, 55 * s);
  parts.push(`<circle cx="${n(clothX + dr + 6)}" cy="${n(ground - dr - 2)}" r="${n(dr)}" fill="#fff" stroke="${INK}" stroke-width="1.2"/>`);
  parts.push(`<circle cx="${n(clothX + dr + 6)}" cy="${n(ground - dr - 2)}" r="${n(dr * 0.55)}" fill="none" stroke="${INK}" stroke-width="0.8"/>`);

  // Dimensions.
  parts.push(dim(px - 40, top, px - 40, ground, `${heightMm}`));
  if (cap) parts.push(dim(px - 40, top - capT * s, px - 40, top, ''));
  parts.push(dim(px - 40, ground, px - 40, ground + embed * s, `${embed}`));
  parts.push(dim(clothX, top - 14, backX, top - 14, `${drainDepth}`));

  // Labels, to the right.
  const lx = right + 14;
  const label = (yy, s1, s2, toX, toY, colour = INK) => {
    const out = [text(lx, yy, s1, { size: 11, weight: 'bold', fill: colour })];
    if (s2) out.push(text(lx, yy + 13, s2, { size: 10.5, fill: MUTED }));
    out.push(line(lx - 4, yy - 4, toX, toY, `stroke="${MUTED}" stroke-width="0.7"`));
    return out.join('');
  };
  const len = (P.lengthMm / 1000).toFixed(1);
  const ly0 = cap ? top - 32 : top + 4;
  if (cap) parts.push(label(ly0, cap.label, `${capT}mm, over the post and rail`, px + postW / 2, top - capT * s / 2));
  parts.push(label(ly0 + (cap ? 36 : 0), `${take.spec.components.topsoil.label.replace(/ \(m³\)/, '')} ${take.drainage.topsoilMm}mm`, 'Over the drainage metal', clothX + drainW * 0.7, top + (metalTop - top) / 2));
  parts.push(label(top + 40, `${P.post.short} post, ${len}m`, `${run.spacingMm} centres, concreted`, px + postW / 2, top + 30));
  parts.push(label(top + 76, `${take.spec.rail.label.replace(/ rail$/, '')} rails`, `${courses} high, ${take.spec.components.screw.label.toLowerCase()}`, railX + railW / 2, top + (ground - top) * 0.35));
  parts.push(label(top + 112, 'Drainage metal', `To the underside of the top rail`, clothX + drainW * 0.6, metalTop + (ground - metalTop) * 0.45));
  parts.push(label(top + 148, 'Filter cloth', 'Behind the rails and under the metal', clothX + 1.5, top + (ground - top) * 0.75, '#1d4ed8'));
  parts.push(label(top + 184, take.spec.components.drain.label, 'Along the bottom of the wall', clothX + dr * 2 + 6, ground - dr - 2));
  parts.push(text(x, ground - 6, 'Low side', { size: 10, fill: SOIL }));
  parts.push(text(right - 4, soilTop - 6, 'Retained', { size: 10, fill: SOIL, anchor: 'end' }));
  parts.push('</g>');
  return parts.join('');
}

function scheduleRows(take) {
  const d = take.drainage;
  const len = mm => `${(mm / 1000).toFixed(1)}m`;
  const rows = [
    ['Wall', `${take.lengthM}m in ${take.runs.length} run${take.runs.length === 1 ? '' : 's'}, ${heightWords(take.minMm, take.maxMm)} high (${take.faceM2}m²)`],
    ['Posts', take.posts.groups.map(g => `${g.count} × ${g.post.short} ${len(g.lengthMm)}`).join(', ')],
    ['Centres', [...new Set(take.runs.map(r => r.setSpacingMm))].map(x => `${x}mm`).join(' / ') + `${take.posts.corners ? `, ${take.posts.corners} corner post${take.posts.corners === 1 ? '' : 's'} shared` : ''}`],
    ['Rails', `${take.rails.metres}m: ${take.rails.cut.byLength.map(l => `${l.count} × ${len(l.mm)}`).join(' + ') || 'by the metre'}`],
  ];
  for (const c of take.caps) rows.push(['Cap', `${c.cap.label}, ${c.metres}m: ${c.cut.byLength.map(l => `${l.count} × ${len(l.mm)}`).join(' + ')}`]);
  rows.push(
    ['Screws', `${take.screws} (${take.spec.rules.screwsPerRailPerPost} per rail at each post)`],
    ['Concrete', `${take.concreteBags} bags`],
    ['Drainage', `${d.clothM2}m² cloth, ${d.drainM}m coil drain`],
    ['Metal', `${d.metalM3}m³ drainage metal, ${d.topsoilM3}m³ topsoil`],
  );
  return rows;
}

/** The same wall gets the same number. */
export function wallDrawingNumber(take) {
  return `RW-${take.post.key.toUpperCase()}-${take.maxMm}-${Math.round(take.lengthM * 10)}-R${take.runs.length}${take.cap ? '-C' : ''}`;
}

/** The whole sheet. opts: { logo, company, date, title, lines } (lines: the runs as drawn, in metres) */
export function wallDrawingSvg(take, opts = {}) {
  const parts = [];
  const date = opts.date || new Date().toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' });
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`);
  parts.push(rect(20, 20, W - 40, H - 40, 'none', 'stroke-width="2"'));
  parts.push(viewTitle(40, 52, 'PLAN', `${take.runs.length} run${take.runs.length === 1 ? '' : 's'}, ${take.lengthM}m`));
  parts.push(planView(take, runGeometry(take, opts.lines), 30, 70, 420, 340));
  parts.push(line(460, 40, 460, 410, `stroke="${MUTED}" stroke-dasharray="2 4"`));
  parts.push(viewTitle(480, 52, 'ELEVATION', `From the low side. ${take.posts.count} posts, rails behind them${take.cap ? ', top cap' : ''}; every joint on a post`));
  parts.push(elevationView(take, 470, 86, W - 500, 324));
  parts.push(line(30, 420, W - 30, 420, `stroke="${MUTED}" stroke-dasharray="2 4"`));
  parts.push(viewTitle(40, 448, 'SECTION', `Through the tallest post (run ${take.tallest.run})`));
  parts.push(section(take, 40, 470, 600, 490));

  let sy = 448;
  const sx = 680;
  parts.push(text(sx, sy, 'SCHEDULE', { size: 13, weight: 'bold' }));
  for (const [k, v] of scheduleRows(take)) {
    // Long rows wrap at their commas.
    const rows = [''];
    for (const bit of v.split(', ')) {
      const cur = rows[rows.length - 1];
      if (cur && `${cur}, ${bit}`.length > 58) rows.push(bit); else rows[rows.length - 1] = cur ? `${cur}, ${bit}` : bit;
    }
    rows.forEach((r, j) => {
      sy += j ? 15 : 19;
      parts.push((j ? '' : text(sx, sy, k, { size: 11, fill: MUTED })) + text(sx + 64, sy, r, { size: 11.5 }));
    });
  }
  const notes = [
    `Posts ${take.spec.rules.embedPerHeight} × the exposed height into the ground (at least ${take.spec.rules.minEmbedMm}mm). Check on site.`,
    'Rails behind the posts, joints on a post. Not an engineered design.',
    ...take.warnings,
  ];
  sy += 24;
  parts.push(text(sx, sy, 'NOTES', { size: 13, weight: 'bold' }));
  for (const [i, note] of notes.entries()) {
    const words = note.split(' '); const rows = [''];
    for (const w of words) {
      const cur = rows[rows.length - 1];
      if (`${cur} ${w}`.trim().length > 50 && cur) rows.push(w); else rows[rows.length - 1] = `${cur} ${w}`.trim();
    }
    rows.forEach((r, j) => { sy += 15; parts.push(text(sx, sy, `${j === 0 ? `${i + 1}. ` : '    '}${r}`, { size: 10.5, fill: i > 1 ? AMBER : INK, weight: i > 1 && note.includes('consent') ? 'bold' : 'normal' })); });
    if (sy > H - 40) break;
  }

  const tx = 1060; const ty = 640; const tw = W - 20 - tx; const th = H - 20 - ty;
  parts.push(rect(tx, ty, tw, th, '#ffffff', 'stroke-width="1.5"'));
  parts.push(text(tx + 12, ty + 22, 'DRAWING', { size: 10, fill: MUTED }));
  const title = opts.title || `Retaining wall, ${take.lengthM}m, ${heightWords(take.minMm, take.maxMm)}`;
  parts.push(text(tx + 12, ty + 44, title, { size: title.length > 34 ? 12.5 : 15, weight: 'bold' }));
  parts.push(line(tx, ty + 62, tx + tw, ty + 62));
  const row = (label, value, x, yy, size = 12.5) => text(x, yy, label, { size: 10, fill: MUTED }) + text(x, yy + 18, value, { size, weight: 'bold' });
  parts.push(row('TYPE', 'Timber pole wall', tx + 12, ty + 82));
  parts.push(row('UNITS', 'mm', tx + 150, ty + 82));
  parts.push(row('SCALE', 'NTS', tx + 210, ty + 82));
  parts.push(line(tx, ty + 112, tx + tw, ty + 112));
  const no = wallDrawingNumber(take);
  parts.push(row('DWG NO.', no, tx + 12, ty + 132, no.length > 18 ? 10.5 : 12.5));
  parts.push(row('DATE', date, tx + 190, ty + 132, 11.5));
  parts.push(line(tx, ty + 162, tx + tw, ty + 162));
  parts.push(text(tx + 12, ty + 184, opts.company || 'Dekker Group', { size: 12, weight: 'bold' }));
  parts.push(text(tx + 12, ty + 202, 'Drawn by the Retaining wall calculator', { size: 10, fill: MUTED }));
  if (opts.logo) {
    parts.push(`<image href="${esc(opts.logo)}" x="${tx + 12}" y="${ty + 214}" width="${tw - 24}" height="${th - 224}" preserveAspectRatio="xMidYMid meet"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${parts.join('')}</svg>`;
}
