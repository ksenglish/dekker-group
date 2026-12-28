// The deck's technical drawing for the quote (Kyle, 29/12/2026): the decking
// and joists on one plan, the bearers and piles on another, a section through
// it at its height, and the schedule of what it's built from. Drawn from the
// same take-off that priced it, so the drawing and the order can't disagree.

export const W = 1400;
export const H = 990;   // A4 landscape, like the fence drawings
const INK = '#111827';
const MUTED = '#64748b';
const TIMBER = '#8b5e34';

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = v => Math.round(v * 10) / 10;
const text = (x, y, s, { size = 12, weight = 'normal', fill = INK, anchor = 'start' } = {}) =>
  `<text x="${n(x)}" y="${n(y)}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;
const rect = (x, y, w, h, fill = 'none', extra = '') =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(Math.max(0, w))}" height="${n(Math.max(0, h))}" fill="${fill}" ${/\bstroke=/.test(extra) ? '' : `stroke="${INK}"`} ${extra}/>`;
const line = (x1, y1, x2, y2, extra = '') =>
  `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" ${/\bstroke=/.test(extra) ? '' : `stroke="${INK}"`} ${extra}/>`;

function viewTitle(x, y, title, sub) {
  return text(x, y, title, { size: 15, weight: 'bold' }) + text(x, y + 17, sub, { size: 11, fill: MUTED });
}

/** A dimension line with its figure, between two points on the sheet. */
function dim(x1, y1, x2, y2, label, offset = 18) {
  const horizontal = Math.abs(y2 - y1) < Math.abs(x2 - x1);
  const ox = horizontal ? 0 : -offset; const oy = horizontal ? -offset : 0;
  const a = { x: x1 + ox, y: y1 + oy }; const b = { x: x2 + ox, y: y2 + oy };
  const tick = (p) => (horizontal
    ? line(p.x, p.y - 5, p.x, p.y + 5, 'stroke-width="1"')
    : line(p.x - 5, p.y, p.x + 5, p.y, 'stroke-width="1"'));
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const t = horizontal
    ? text(mid.x, mid.y - 5, label, { size: 11, anchor: 'middle' })
    : `<text x="${n(mid.x - 6)}" y="${n(mid.y)}" font-family="Helvetica, Arial, sans-serif" font-size="11" text-anchor="middle" transform="rotate(-90 ${n(mid.x - 6)} ${n(mid.y)})">${esc(label)}</text>`;
  return line(a.x, a.y, b.x, b.y, 'stroke-width="0.8"') + tick(a) + tick(b) + t;
}

/** A plan of the deck fitted into a box: 'deck' or 'frame' view. */
function planView(take, view, bx, by, bw, bh) {
  const L = take.deck.layout;
  const F = take.frame;
  const xs = L.outline.map(p => p.x); const ys = L.outline.map(p => p.y);
  const x0 = Math.min(...xs); const y0 = Math.min(...ys);
  const wM = Math.max(...xs) - x0; const hM = Math.max(...ys) - y0;
  const k = Math.min((bw - 60) / wM, (bh - 60) / hM);
  const ox = bx + 40 + ((bw - 60) - wM * k) / 2; const oy = by + 36 + ((bh - 60) - hM * k) / 2;
  const X = v => ox + (v - x0) * k; const Y = v => oy + (v - y0) * k;
  const poly = pts => pts.map(p => `${n(X(p.x))},${n(Y(p.y))}`).join(' ');
  const out = [];
  out.push(`<polygon points="${poly(L.outline)}" fill="#fff" stroke="${INK}" stroke-width="1.6"/>`);
  const ax = L.axis === 'x';
  const bar = (at, from, to, widthM, style) => (ax
    ? `<rect x="${n(X(at - widthM / 2))}" y="${n(Y(from))}" width="${n(widthM * k)}" height="${n((to - from) * k)}" ${style}/>`
    : `<rect x="${n(X(from))}" y="${n(Y(at - widthM / 2))}" width="${n((to - from) * k)}" height="${n(widthM * k)}" ${style}/>`);
  if (view === 'deck') {
    // Boards, thin; the frame if there is one.
    const half = L.boardWidthM / 2;
    for (const b of L.boards) {
      out.push(ax
        ? `<rect x="${n(X(b.a0))}" y="${n(Y(b.at - half))}" width="${n((b.a1 - b.a0) * k)}" height="${n(L.boardWidthM * k)}" fill="none" stroke="${INK}" stroke-width="0.35"/>`
        : `<rect x="${n(X(b.at - half))}" y="${n(Y(b.a0))}" width="${n(L.boardWidthM * k)}" height="${n((b.a1 - b.a0) * k)}" fill="none" stroke="${INK}" stroke-width="0.35"/>`);
    }
    if (take.design === 'frame') {
      out.push(`<polygon points="${poly(L.field)}" fill="none" stroke="${INK}" stroke-width="0.8"/>`);
      L.outline.forEach((p, i) => out.push(line(X(p.x), Y(p.y), X(L.field[i].x), Y(L.field[i].y), 'stroke-width="0.8"')));
    }
    // Joists over the boards, the way Ekodeck draw them.
    for (const j of L.joists) {
      for (const s of j.spans) out.push(bar(j.at, s.from, s.to, Math.max(L.joistWidthM, 0.05), 'fill="#727272" fill-opacity="0.55" stroke="none"'));
    }
  } else {
    for (const j of L.joists) {
      for (const s of j.spans) out.push(bar(j.at, s.from, s.to, Math.max(L.joistWidthM, 0.04), 'fill="#cbd5e1" stroke="none"'));
    }
    // Bearers run the other way: along the boards' axis.
    for (const b of F.bearers) {
      for (const s of b.spans) {
        out.push(ax
          ? `<rect x="${n(X(s.from))}" y="${n(Y(b.at - F.bearerWidthM / 2))}" width="${n((s.to - s.from) * k)}" height="${n(Math.max(F.bearerWidthM * k, 3))}" fill="${TIMBER}" stroke="none"/>`
          : `<rect x="${n(X(b.at - F.bearerWidthM / 2))}" y="${n(Y(s.from))}" width="${n(Math.max(F.bearerWidthM * k, 3))}" height="${n((s.to - s.from) * k)}" fill="${TIMBER}" stroke="none"/>`);
      }
    }
    const ps = Math.max(F.pileSizeM * k, 7);
    for (const p of F.piles) {
      out.push(`<rect x="${n(X(p.x) - ps / 2)}" y="${n(Y(p.y) - ps / 2)}" width="${n(ps)}" height="${n(ps)}" fill="${p.braced ? '#dc2626' : INK}" stroke="#fff" stroke-width="1"/>`);
    }
    // Spacing figures on the first bearer and between the first two.
    const first = F.bearers[0];
    if (first && F.piles.length > 1) {
      const along = F.piles.filter(p => Math.abs((ax ? p.y : p.x) - first.at) < 0.01)
        .map(p => (ax ? p.x : p.y)).sort((a, b) => a - b);
      if (along.length > 1) {
        const gap = Math.round((along[1] - along[0]) * 1000);
        out.push(ax
          ? dim(X(along[0]), Y(first.at), X(along[1]), Y(first.at), `${gap} piles`, -16)
          : dim(X(first.at), Y(along[0]), X(first.at), Y(along[1]), `${gap} piles`, -16));
      }
    }
    if (F.bearers.length > 1) {
      const a = F.bearers[0].at; const b = F.bearers[1].at;
      const gap = Math.round((b - a) * 1000);
      out.push(ax
        ? dim(X(x0 + wM), Y(a), X(x0 + wM), Y(b), `${gap} bearers`, -22)
        : dim(X(a), Y(y0 + hM), X(b), Y(y0 + hM), `${gap} bearers`, -22));
    }
  }
  // Overall sizes.
  out.push(dim(X(x0), Y(y0), X(x0 + wM), Y(y0), `${Math.round(wM * 1000)}`, 14));
  out.push(dim(X(x0), Y(y0), X(x0), Y(y0 + hM), `${Math.round(hM * 1000)}`, 14));
  return out.join('');
}

/** A section through the deck at its tallest pile. */
function section(take, x, y) {
  const out = [];
  const k = 0.16;
  const board = take.board.thicknessMm; const joist = take.joist.depthMm; const bearer = take.bearer.depthMm;
  const above = Math.max(0, take.piles.tallestAboveMm); const embed = take.embedMm;
  const ground = y + 30 + (board + joist + bearer + above) * k;
  let top = y + 30;
  const left = x + 20; const width = 300;
  out.push(rect(left, top, width, board * k, '#e5e7eb', 'stroke-width="1"'));
  out.push(text(left + width + 10, top + board * k, `Decking ${take.board.thicknessMm}mm`, { size: 10.5 }));
  top += board * k;
  out.push(rect(left, top, width, joist * k, '#f3f4f6', 'stroke-width="1"'));
  out.push(text(left + width + 10, top + joist * k / 2 + 4, `Joist ${take.joist.size} at ${take.joistSpacingMm} crs`, { size: 10.5 }));
  top += joist * k;
  const bx = left + width / 2 - (take.bearer.widthMm * k) / 2;
  out.push(rect(bx - 30, top, take.bearer.widthMm * k + 60, bearer * k, TIMBER, 'stroke-width="1" fill-opacity="0.75"'));
  out.push(text(left + width + 10, top + bearer * k / 2 + 4, `Bearer ${take.bearer.size}`, { size: 10.5 }));
  top += bearer * k;
  const pw = 125 * k;
  out.push(rect(left + width / 2 - pw / 2, top, pw, above * k + embed * k, '#d6c3a5', 'stroke-width="1"'));
  out.push(line(x, ground, x + width + 40, ground, `stroke="${MUTED}" stroke-width="1.5"`));
  out.push(text(x, ground + 14, 'GROUND', { size: 9.5, fill: MUTED }));
  const fw = 350 * k;
  out.push(rect(left + width / 2 - fw / 2, ground, fw, embed * k, '#e5e7eb', 'stroke-dasharray="3 3" stroke-width="1" fill-opacity="0.6"'));
  out.push(text(left + width + 10, ground + embed * k / 2 + 4, `H5 pile, ${embed}mm in concrete`, { size: 10.5 }));
  out.push(dim(left - 6, y + 30, left - 6, ground, `${take.maxHeightMm}`, 10));
  return out.join('');
}

/** The schedule: what the deck is built from, in the order it goes together. */
function scheduleRows(take) {
  const pile = take.piles.byLength.map(p => `${p.count} × ${p.mm ? `${(p.mm / 1000).toFixed(1)}m` : 'over-length'}`).join(', ');
  return [
    ['Deck', `${take.areaM2}m², ${take.perimeterM}m round`],
    ['Decking', `${take.board.label}, ${take.deck.stockLengths} × ${(take.board.lengthMm / 1000).toFixed(1)}m${take.design === 'frame' ? ', picture frame' : ''}`],
    ['Joists', `${take.joist.size} at ${take.joistSpacingMm} crs, ${take.joists.count} + ${take.joists.rims} boundary`],
    ['Bearers', `${take.bearer.size}, ${take.bearers.count} lines`],
    ['Piles', `${take.piles.count} (${pile}), at up to ${take.piles.spacingMm} crs`],
    ...(take.piles.braces ? [['Bracing', `${take.piles.braces} braces, ${take.piles.braced} piles over ${take.bracedOverMm}mm`]] : []),
    ['Height', take.heightNearMm === take.heightFarMm ? `${take.heightNearMm}mm above ground` : `${take.heightNearMm} to ${take.heightFarMm}mm above ground`],
  ];
}

/**
 * The sheet as SVG.
 * opts: { logo, company, date, title }
 */
/**
 * One plan on its own (Kyle, 29/12/2026): decking and joists, or bearers and
 * piles, for the drawing kept beside the questions.
 */
export function deckPlanSvg(take, view = 'deck', w = 720, h = 540) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="Inter, Arial, sans-serif">`
    + `<rect x="0" y="0" width="${w}" height="${h}" fill="#ffffff"/>${planView(take, view, 0, 0, w - 10, h - 10)}</svg>`;
}

export function deckDrawingSvg(take, opts = {}) {
  const parts = [];
  const date = opts.date || new Date().toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' });
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`);
  parts.push(rect(20, 20, W - 40, H - 40, 'none', 'stroke-width="2"'));
  parts.push(viewTitle(40, 52, 'DECKING & JOISTS', `${take.board.label}, joists ${take.joist.size} at ${take.joistSpacingMm} crs`));
  parts.push(planView(take, 'deck', 30, 60, 660, 520));
  parts.push(line(700, 30, 700, 590, `stroke="${MUTED}" stroke-dasharray="2 4"`));
  parts.push(viewTitle(720, 52, 'BEARERS & PILES', `Bearers ${take.bearer.size}, piles ${take.pileLabel}${take.piles.braced ? '; red piles braced' : ''}`));
  parts.push(planView(take, 'frame', 710, 60, 660, 520));
  parts.push(line(30, 600, W - 30, 600, `stroke="${MUTED}" stroke-dasharray="2 4"`));
  parts.push(viewTitle(40, 628, 'SECTION', 'At the tallest pile'));
  parts.push(section(take, 40, 640));

  // Schedule.
  let sy = 628;
  const sx = 560;
  parts.push(text(sx, sy, 'SCHEDULE', { size: 13, weight: 'bold' }));
  for (const [k, v] of scheduleRows(take)) {
    sy += 20;
    parts.push(text(sx, sy, k, { size: 11, fill: MUTED }) + text(sx + 70, sy, v, { size: 11.5 }));
  }
  // Notes, then any warnings.
  const notes = [
    'Sizes and spacings are the calculator\u2019s, based on NZS 3604. Check on site.',
    ...take.warnings,
  ];
  sy += 26;
  parts.push(text(sx, sy, 'NOTES', { size: 13, weight: 'bold' }));
  for (const [i, note] of notes.entries()) {
    // Wrap at about 62 characters.
    const words = note.split(' '); const rows = [''];
    for (const w of words) {
      const cur = rows[rows.length - 1];
      if (`${cur} ${w}`.trim().length > 62 && cur) rows.push(w); else rows[rows.length - 1] = `${cur} ${w}`.trim();
    }
    rows.forEach((r, j) => { sy += 16; parts.push(text(sx, sy, `${j === 0 ? `${i + 1}. ` : '    '}${r}`, { size: 10.5, fill: i > 0 ? '#b45309' : INK })); });
    if (sy > H - 40) break;
  }

  // Title block, bottom right.
  const tx = 1000; const ty = 640; const tw = W - 20 - tx; const th = H - 20 - ty;
  parts.push(rect(tx, ty, tw, th, '#ffffff', 'stroke-width="1.5"'));
  parts.push(text(tx + 12, ty + 22, 'DRAWING', { size: 10, fill: MUTED }));
  parts.push(text(tx + 12, ty + 44, opts.title || `Deck, ${take.areaM2}m²`, { size: 15, weight: 'bold' }));
  parts.push(line(tx, ty + 62, tx + tw, ty + 62));
  const row = (label, value, x, y) => text(x, y, label, { size: 10, fill: MUTED }) + text(x, y + 18, value, { size: 12.5, weight: 'bold' });
  parts.push(row('STANDARD', 'NZS 3604 (guide)', tx + 12, ty + 82));
  parts.push(row('UNITS', 'mm', tx + 150, ty + 82));
  parts.push(row('SCALE', 'NTS', tx + 205, ty + 82));
  parts.push(line(tx, ty + 112, tx + tw, ty + 112));
  parts.push(row('DWG NO.', opts.dwgNo || deckDrawingNumber(take), tx + 12, ty + 132));
  parts.push(row('DATE', date, tx + 205, ty + 132));
  parts.push(line(tx, ty + 162, tx + tw, ty + 162));
  parts.push(text(tx + 12, ty + 184, opts.company || 'Dekker Group', { size: 12, weight: 'bold' }));
  parts.push(text(tx + 12, ty + 202, 'Drawn by the Deck calculator', { size: 10, fill: MUTED }));
  if (opts.logo) {
    parts.push(`<image href="${esc(opts.logo)}" x="${tx + 230}" y="${ty + 170}" width="${tw - 242}" height="${th - 180}" preserveAspectRatio="xMidYMid meet"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${parts.join('')}</svg>`;
}

/** The same deck gets the same number. */
export function deckDrawingNumber(take) {
  return `DK-${take.board.key.toUpperCase().slice(0, 6)}-${Math.round(take.areaM2 * 10)}-${take.joist.size.replace('x', '')}-${take.maxHeightMm}`;
}

/** The sheet as a PNG data URL, for the quote. Browser only. */
export function deckSvgToPng(svg, width = 2100) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = Math.round(width * H / W);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/png'));
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not draw the drawing')); };
    img.src = url;
  });
}
