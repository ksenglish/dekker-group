// The retaining wall's technical drawing (Kyle, 30/12/2026): one A4
// landscape sheet in the same style as the fence and deck drawings. The
// elevation along the top, the section through the wall below it (post,
// rails, filter cloth, coil drain, drainage metal and topsoil), the
// schedule, notes and the title block.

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

/** The wall seen from the front, at one scale both ways, within the box. */
function elevation(take, bx, by, bw, bh) {
  const parts = [];
  const { lengthMm, heightMm } = take;
  const embed = take.posts.embedMm;
  const totalH = heightMm + embed;
  const s = Math.min((bw - 130) / lengthMm, (bh - 50) / totalH);
  const wallW = lengthMm * s;
  const x0 = bx + (bw - wallW) / 2;
  const ground = by + 20 + heightMm * s;
  const postW = Math.max(3, take.post.sizeMm * s);
  // Ground, and below it the post depth dashed.
  parts.push(line(bx, ground, bx + bw, ground, `stroke="${SOIL}" stroke-width="2"`));
  // Rails behind the posts, one row per 150.
  const railH = take.spec.rules.railDepthMm * s;
  for (let i = 0; i < take.rails.courses; i++) {
    const top = ground - (i + 1) * railH;
    const y = Math.max(top, ground - heightMm * s);
    parts.push(rect(x0, y, wallW, ground - i * railH - y, RAIL, `stroke-width="${railH > 4 ? 0.6 : 0.3}"`));
  }
  const bayMm = take.posts.spacingMm;
  // Posts.
  for (let i = 0; i < take.posts.count; i++) {
    const cx = x0 + Math.min(lengthMm, i * bayMm) * s;
    parts.push(rect(cx - postW / 2, ground - heightMm * s, postW, heightMm * s, TIMBER, 'stroke-width="0.6"'));
    parts.push(rect(cx - postW / 2, ground, postW, embed * s, 'none', 'stroke-width="0.6" stroke-dasharray="3 3"'));
  }
  // Dimensions.
  parts.push(dim(x0, ground + embed * s + 22, x0 + wallW, ground + embed * s + 22, `${lengthMm} (${take.lengthM}m)`, 'below'));
  if (take.posts.count > 1) {
    const x1 = x0; const x2 = x0 + bayMm * s;
    parts.push(dim(x1, ground - heightMm * s - 10, x2, ground - heightMm * s - 10, `${bayMm} crs`));
  }
  parts.push(dim(x0 - 18, ground - heightMm * s, x0 - 18, ground, `${heightMm}`));
  parts.push(dim(x0 - 18, ground, x0 - 18, ground + embed * s, `${embed}`));
  parts.push(text(x0 + wallW + 8, ground - 4, 'Ground', { size: 10.5, fill: SOIL }));
  return parts.join('');
}

/** A cut through the wall, the retained side to the right. */
function section(take, x, y, boxW, boxH) {
  const parts = [];
  const R = take.spec.rules;
  const { heightMm } = take;
  const embed = take.posts.embedMm;
  const drainDepth = take.drainage.depthMm;
  const s = Math.min((boxH - 70) / (heightMm + embed), (boxW - 330) / (take.post.sizeMm + R.railThickMm + drainDepth + 500));
  const ground = y + 20 + heightMm * s;
  const postW = take.post.sizeMm * s;
  const px = x + 120;
  const railX = px + postW;
  const railW = R.railThickMm * s;
  const clothX = railX + railW;
  const drainW = drainDepth * s;
  const backX = clothX + drainW;
  const top = ground - heightMm * s;
  const metalTop = ground - take.drainage.metalHeightMm * s;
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
  for (let i = 0; i < take.rails.courses; i++) {
    const yb = ground - i * R.railDepthMm * s;
    const yt = Math.max(top, ground - (i + 1) * R.railDepthMm * s);
    parts.push(rect(railX, yt, railW, yb - yt, RAIL, 'stroke-width="0.8"'));
  }
  // Filter cloth: up the back of the rails and under the metal.
  parts.push(`<path d="M${n(clothX + 1.5)} ${n(top)} L${n(clothX + 1.5)} ${n(ground + 2)} L${n(backX)} ${n(ground + 2)}" fill="none" stroke="#1d4ed8" stroke-width="2" stroke-dasharray="6 3"/>`);
  // Coil drain at the bottom.
  const dr = Math.max(6, 55 * s);
  parts.push(`<circle cx="${n(clothX + dr + 6)}" cy="${n(ground - dr - 2)}" r="${n(dr)}" fill="#fff" stroke="${INK}" stroke-width="1.2"/>`);
  parts.push(`<circle cx="${n(clothX + dr + 6)}" cy="${n(ground - dr - 2)}" r="${n(dr * 0.55)}" fill="none" stroke="${INK}" stroke-width="0.8"/>`);

  // Dimensions.
  parts.push(dim(px - 40, top, px - 40, ground, `${heightMm}`));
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
  const len = (take.posts.lengthMm / 1000).toFixed(1);
  parts.push(label(top + 4, `${take.spec.components.topsoil.label.replace(/ \(m³\)/, '')} ${take.drainage.topsoilMm}mm`, 'Over the drainage metal', clothX + drainW * 0.7, top + (metalTop - top) / 2));
  parts.push(label(top + 40, `${take.post.short} post, ${len}m`, `${take.posts.spacingMm} centres, concreted`, px + postW / 2, top + 30));
  parts.push(label(top + 76, `${take.spec.rail.label.replace(/ rail$/, '')} rails`, `${take.rails.courses} high, ${take.spec.components.screw.label.toLowerCase()}`, railX + railW / 2, top + (ground - top) * 0.35));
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
  return [
    ['Wall', `${take.lengthM}m long × ${take.heightMm}mm high (${take.faceM2}m²)`],
    ['Posts', `${take.posts.count} × ${take.post.label}, ${(take.posts.lengthMm / 1000).toFixed(1)}m`],
    ['Centres', `${take.posts.spacingMm}mm, ${take.posts.embedMm}mm in the ground`],
    ['Rails', `${take.rails.courses} rows, ${take.rails.metres}m: ${take.rails.cut.byLength.map(l => `${l.count} × ${(l.mm / 1000).toFixed(1)}m`).join(' + ') || 'by the metre'}`],
    ['Screws', `${take.screws} (${take.spec.rules.screwsPerRailPerPost} per rail at each post)`],
    ['Concrete', `${take.concreteBags} bags`],
    ['Cloth', `${d.clothM2}m²`],
    ['Drain', `${d.drainM}m coil drain`],
    ['Metal', `${d.metalM3}m³ drainage metal`],
    ['Topsoil', `${d.topsoilM3}m³`],
  ];
}

/** The same wall gets the same number. */
export function wallDrawingNumber(take) {
  return `RW-${take.post.key.toUpperCase()}-${take.heightMm}-${Math.round(take.lengthM * 10)}`;
}

/** The whole sheet. opts: { logo, company, date, title } */
export function wallDrawingSvg(take, opts = {}) {
  const parts = [];
  const date = opts.date || new Date().toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' });
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`);
  parts.push(rect(20, 20, W - 40, H - 40, 'none', 'stroke-width="2"'));
  parts.push(viewTitle(40, 52, 'ELEVATION', `From the low side. ${take.posts.count} posts, ${take.rails.courses} rows of rails behind them, every rail joint on a post`));
  parts.push(elevation(take, 30, 92, W - 60, 318));
  parts.push(line(30, 420, W - 30, 420, `stroke="${MUTED}" stroke-dasharray="2 4"`));
  parts.push(viewTitle(40, 448, 'SECTION', 'Through a post'));
  parts.push(section(take, 40, 470, 600, 490));

  let sy = 448;
  const sx = 680;
  parts.push(text(sx, sy, 'SCHEDULE', { size: 13, weight: 'bold' }));
  for (const [k, v] of scheduleRows(take)) {
    sy += 19;
    parts.push(text(sx, sy, k, { size: 11, fill: MUTED }) + text(sx + 64, sy, v, { size: 11.5 }));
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
  const title = opts.title || `Retaining wall, ${take.lengthM}m × ${take.heightMm}mm`;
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
