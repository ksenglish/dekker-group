// The fence's technical drawing, drawn on the spot from what was picked
// (Kyle, 28/12/2026), in place of a drawing uploaded per height.
//
// Plain SVG, built from the same numbers the take-off uses (palingFence.js):
// elevation, section and plan, dimensions in millimetres on the big figures
// only, a notes panel, and a title block with the fence's name, "Standard",
// the units, a drawing number and the logo bottom right. The calculator shows
// it as the questions are answered, and the finished one goes on the quote as
// the line's technical drawing.
//
// No product photos and nothing guessed: what isn't known (a model's panel
// pattern, say) is drawn plainly rather than made up.
import {
  readSpec, fenceLevels, fenceTitle, GROOVED_CAP, FLAT_CAP, STD_POST, ALT_POST, coverFor, CLADDINGS, FIXING_WORDS,
} from './palingFence.js';

const W = 1400;
const H = 990;   // A4 landscape
const INK = '#0f172a';
const TIMBER = '#f5e6cc';
const POST = '#e7d3ae';
const CONCRETE = '#e2e8f0';
const MUTED = '#64748b';
// Metal and board styles; recoloured with the colour picked.
const PANEL = '#f1f5f9';
const PANEL_BOARD = '#e7e5e4';
const POST_METAL = '#cbd5e1';
const HARDWARE = '#94a3b8';   // hinges and latch: seen on any colour
const FONT = 'Arial, Helvetica, sans-serif';

const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = n => Math.round(n * 10) / 10;

// The stroke unless `extra` says otherwise: an attribute given twice makes
// the SVG invalid.
function strokeAttrs(extra) {
  const set = {};
  for (const m of String(extra).matchAll(/([\w-]+)="([^"]*)"/g)) set[m[1]] = m[2];
  const all = { stroke: INK, 'stroke-width': '1', ...set };
  return Object.entries(all).map(([k, v]) => `${k}="${v}"`).join(' ');
}
function rect(x, y, w, h, fill = 'none', extra = '') {
  return `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(Math.max(0, w))}" height="${r1(Math.max(0, h))}" fill="${fill}" ${strokeAttrs(extra)}/>`;
}
const line = (x1, y1, x2, y2, extra = '') =>
  `<line x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" ${strokeAttrs(extra)}/>`;
const text = (x, y, t, { size = 12, anchor = 'start', weight = 'normal', fill = INK, rotate = 0 } = {}) =>
  `<text x="${r1(x)}" y="${r1(y)}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${
    rotate ? ` transform="rotate(${rotate} ${r1(x)} ${r1(y)})"` : ''}>${esc(t)}</text>`;

// A dimension line with ticks and its figure.
function dimH(x1, x2, y, label) {
  return [
    line(x1, y, x2, y),
    line(x1, y - 5, x1, y + 5), line(x2, y - 5, x2, y + 5),
    line(x1 - 3, y + 3, x1 + 3, y - 3), line(x2 - 3, y + 3, x2 + 3, y - 3),
    text((x1 + x2) / 2, y - 5, label, { size: 12, anchor: 'middle' }),
  ].join('');
}
function dimV(x, y1, y2, label, side = 'left') {
  const tx = side === 'left' ? x - 6 : x + 14;
  return [
    line(x, y1, x, y2),
    line(x - 5, y1, x + 5, y1), line(x - 5, y2, x + 5, y2),
    line(x - 3, y1 + 3, x + 3, y1 - 3), line(x - 3, y2 + 3, x + 3, y2 - 3),
    text(tx, (y1 + y2) / 2, label, { size: 12, anchor: 'middle', rotate: -90 }),
  ].join('');
}
function leader(x1, y1, x2, y2, label, anchor = 'start') {
  return `${line(x1, y1, x2, y2, `stroke="${MUTED}"`)}<circle cx="${r1(x1)}" cy="${r1(y1)}" r="2" fill="${INK}"/>${
    text(x2 + (anchor === 'start' ? 4 : -4), y2 + 4, label, { size: 11, anchor })}`;
}
function ground(x1, x2, y) {
  const hatch = [];
  for (let x = x1; x < x2; x += 14) hatch.push(line(x, y, x - 8, y + 8, `stroke="${MUTED}"`));
  return line(x1, y, x2, y, 'stroke-width="1.5"') + hatch.join('');
}
const viewTitle = (x, y, t, scaleNote = '') =>
  text(x, y, t, { size: 14, weight: 'bold' }) + (scaleNote ? text(x, y + 15, scaleNote, { size: 10, fill: MUTED }) : '');

/**
 * What the drawing is of, from the calculator's picks:
 *   kind: 'timber' or a style key; heightMm
 *   timber: cap ('none'|'grooved'|'flat'), layout ('standard'|'alternating'),
 *           gap ('butted'|'gap25'|'overlap'), rails, spec
 *   others: styleLabel, model, panelWidthMm, postMm, finish
 *   either: gate { widthMm } to draw a gate in the second bay;
 *           colour { name, hex } for the stain or powder coat
 */
export function drawingInfo(p) {
  const s = readSpec(p.spec);
  const gw = Number(p.gate?.widthMm);
  const gate = gw >= 500 && gw <= 5000 ? { widthMm: Math.round(gw) } : null;
  const colour = p.colour && /^#[0-9a-f]{6}$/i.test(p.colour.hex || '') ? { name: String(p.colour.name || ''), hex: p.colour.hex } : null;
  if (p.kind === 'timber') {
    const h = s.heights.find(x => x.mm === Number(p.heightMm)) || s.heights[0];
    // Battens or slats in place of palings (Kyle, 30/12/2026), drawn as
    // what they are: battens on the rails, slats across the posts at 1m.
    const cladding = CLADDINGS.includes(p.cladding) ? p.cladding : 'paling';
    const paling = cladding === 'paling';
    const slat = cladding === 'slat';
    const layout = paling && p.layout === 'alternating' ? 'alternating' : 'standard';
    let cap = layout === 'alternating' ? 'flat' : (p.cap || 'none');
    if (!paling && cap === 'grooved') cap = 'flat';
    const gap = paling ? (p.gap === 'overlap' && cap !== 'none' ? 'butted' : (p.gap || 'butted')) : null;
    const gaps = slat ? s.rules.slatGapsMm : s.rules.battenGapsMm;
    const gapMm = paling ? null : (Number.isFinite(Number(p.cladGap)) && p.cladGap !== null && p.cladGap !== '' ? Number(p.cladGap) : gaps[0]);
    const fixing = paling ? 'nails' : (p.fixing === 'screws' ? 'screws' : 'nails');
    const railFix = slat ? null : (layout === 'alternating' || p.railFix === 'between' ? 'between' : 'face');
    // What goes on the face: its width across the fence, how far it stands
    // off, and the step from one to the next.
    const board = paling ? { widthMm: s.rules.palingWidthMm || 150, depthMm: 25, stepMm: coverFor(gap, s.rules) }
      : cladding === 'batten' ? { widthMm: s.rules.battenWidthMm, depthMm: s.rules.battenDepthMm, stepMm: s.rules.battenWidthMm + gapMm }
        : { widthMm: s.rules.slatWidthMm, depthMm: s.rules.slatDepthMm, stepMm: s.rules.slatWidthMm + gapMm };
    return {
      kind: 'timber', cladding, layout, cap, gap, gapMm, fixing, railFix, board,
      heightMm: h.mm, rails: slat ? 0 : (p.rails || h.rails),
      spacingMm: slat ? s.rules.slatMaxSpacingMm : s.rules.maxSpacingMm, embedmentMm: s.rules.embedmentMm,
      palingWidthMm: board.widthMm, coverMm: board.stepMm,
      levels: fenceLevels({ heightMm: h.mm, cap, layout, rules: s.rules, cladding }),
      post: layout === 'alternating' ? ALT_POST : STD_POST,
      title: fenceTitle({ layout, heightMm: h.mm, cap, cladding, gapMm }),
      gate, colour,
    };
  }
  const st = s.styles[p.kind] || { label: 'Fence', bayWidthMm: 2400 };
  return {
    kind: p.kind, heightMm: Number(p.heightMm) || 1800,
    spacingMm: Number(p.panelWidthMm) || st.bayWidthMm || 2400,
    embedmentMm: s.rules.embedmentMm,
    postMm: Number(p.postMm) || 65,
    title: p.title || `${p.model ? `${p.model} ` : ''}${st.label.toLowerCase()} fence - ${Number(p.heightMm) || 1800} high`,
    styleLabel: st.label, model: p.model || null, finish: p.finish || null,
    gate, colour,
  };
}

// ── Timber ──────────────────────────────────────────────────────────────────

// Rails up the post: the bottom one 150 off the ground, the top one 150 below
// the palings (flush with them on an alternating fence), the rest between.
function railHeights(d) {
  const top = d.layout === 'alternating' ? d.heightMm - 50 : d.heightMm - 150 - 100;
  const bottom = 150;
  const n = Math.max(1, d.rails);
  if (n === 1) return [Math.round((top + bottom) / 2)];
  return Array.from({ length: n }, (_, i) => Math.round(bottom + (top - bottom) * i / (n - 1)));
}

// A gate drawn into the second bay (Kyle, 28/12/2026): the leaf, 10 clear
// of each post, hinged on the left, with its brace showing as hidden lines.
function gateBay(d, from, pf) {
  return { from, to: from + d.gate.widthMm + 20 + pf, leafFrom: from + pf / 2 + 10, leafTo: from + pf / 2 + 10 + d.gate.widthMm };
}

function timberElevation(d, ox, oy, k) {
  // Two bays and three posts, from the street side; posts dashed in the ground.
  // With a gate, the second bay is the gate.
  const out = [];
  const pf = d.post.faceMm;
  const g = d.gate ? gateBay(d, d.spacingMm, pf) : null;
  const span = g ? g.to : d.spacingMm * 2;
  const x0 = ox + 70;
  const gy = oy + (d.levels.topMm + 40) * k;
  const X = mm => x0 + mm * k;
  const Y = mm => gy - mm * k;
  const postXs = [0, d.spacingMm, span];
  // Footings and posts below ground.
  for (const px of postXs) {
    out.push(rect(X(px - 150), Y(0), 300 * k, d.embedmentMm * k, CONCRETE, 'stroke-dasharray="4 3"'));
    out.push(rect(X(px - pf / 2), Y(0), pf * k, d.embedmentMm * k, 'none', 'stroke-dasharray="4 3"'));
  }
  const rails = d.rails > 0 ? railHeights(d) : [];
  const alt = d.layout === 'alternating';
  const slat = d.cladding === 'slat';
  const between = d.railFix === 'between';
  const fenceTo = g ? d.spacingMm : span;
  // Posts and rails are behind the palings: drawn after them, as hidden
  // (dashed) lines.
  const hidden = [];
  for (const px of postXs) {
    hidden.push(rect(X(px - pf / 2), Y(d.levels.postTopMm), pf * k, d.levels.postTopMm * k, 'none', `stroke="${MUTED}" stroke-dasharray="5 3"`));
  }
  const railH = alt ? 50 : 100;
  for (const rh of rails) {
    if (between) {
      // Cut to fit between the posts, bay by bay.
      const bayEnds = g ? [[0, d.spacingMm]] : [[0, d.spacingMm], [d.spacingMm, span]];
      for (const [from, to] of bayEnds) {
        hidden.push(rect(X(from + pf / 2), Y(rh + railH), (to - from - pf) * k, railH * k, 'none', `stroke="${MUTED}" stroke-dasharray="5 3"`));
      }
    } else {
      hidden.push(rect(X(0), Y(rh + railH), fenceTo * k, railH * k, 'none', `stroke="${MUTED}" stroke-dasharray="5 3"`));
    }
  }
  // Palings or battens standing up, n of them and their gaps.
  const drawPalings = (from, to, front, top = d.heightMm, bottom = 0) => {
    const n = Math.ceil((to - from) / d.coverMm - 1e-9);
    for (let i = 0; i < n; i++) {
      const x = from + i * d.coverMm;
      const w = Math.min(d.palingWidthMm, to - x + (d.gap === 'overlap' ? 50 : 0));
      if (w <= 0) continue;
      out.push(rect(X(x), Y(top), w * k, (top - bottom) * k, front ? TIMBER : '#fbf5ea', front ? '' : `stroke="${MUTED}"`));
    }
  };
  // Slats laid across, from the ground up, row by row.
  const drawSlats = (from, to, top = d.heightMm, bottom = 0) => {
    const rows = Math.ceil((top - bottom + d.gapMm) / d.coverMm - 1e-9);
    for (let i = 0; i < rows; i++) {
      const y0 = bottom + i * d.coverMm;
      const hgt = Math.min(d.board.widthMm, top - y0);
      if (hgt <= 0) continue;
      out.push(rect(X(from), Y(y0 + hgt), (to - from) * k, hgt * k, TIMBER));
    }
  };
  const clad = (from, to, top, bottom) => (slat ? drawSlats(from, to, top, bottom) : drawPalings(from, to, true, top, bottom));
  if (g) {
    clad(-pf / 2, d.spacingMm + pf / 2);
    // The leaf: the same cladding over a frame, 50 off the ground; rails and
    // brace behind.
    clad(g.leafFrom, g.leafTo, d.heightMm, 50);
    const lw = g.leafTo - g.leafFrom;
    for (const yy of [250, d.heightMm - 250]) {
      hidden.push(rect(X(g.leafFrom), Y(yy + 100), lw * k, 100 * k, 'none', `stroke="${MUTED}" stroke-dasharray="5 3"`));
    }
    hidden.push(line(X(g.leafFrom), Y(300), X(g.leafTo), Y(d.heightMm - 300), `stroke="${MUTED}" stroke-dasharray="5 3"`));
    // Hinges on the left, latch on the right.
    for (const yy of [300, d.heightMm - 300]) out.push(rect(X(g.leafFrom) - 3, Y(yy + 20), 14, 40 * k + 2, HARDWARE));
    out.push(rect(X(g.leafTo) - 12, Y(d.heightMm / 2 + 40), 9, 80 * k, HARDWARE));
  } else if (alt) {
    // Bay one faces the street; bay two is on the far side, seen through.
    drawPalings(-pf / 2, d.spacingMm + pf / 2, true);
    out.push(text(X(d.spacingMm * 1.5), Y(d.heightMm * 0.62), 'Palings on the far side', { size: 11, anchor: 'middle', fill: MUTED }));
  } else {
    clad(-pf / 2, span + pf / 2);
  }
  out.push(...hidden);
  // Cap, over the fence but not the gate.
  const capTo = g ? d.spacingMm + pf / 2 : span + pf / 2;
  if (d.cap === 'grooved') out.push(rect(X(-pf / 2), Y(d.levels.topMm), (capTo + pf / 2) * k, GROOVED_CAP.depthMm * k, POST));
  if (d.cap === 'flat') out.push(rect(X(-pf / 2), Y(d.levels.topMm), (capTo + pf / 2) * k, FLAT_CAP.depthMm * k, POST));
  if (g) {
    // The gate posts stand to the cap's height.
    out.push(rect(X(span - pf / 2), Y(d.levels.topMm), pf * k, (d.levels.topMm - d.heightMm) * k, POST));
  }
  out.push(ground(X(-600), X(span + 600), gy));
  // Big dimensions only.
  out.push(dimH(X(0), X(d.spacingMm), Y(d.levels.topMm) - 22, `${d.spacingMm} CRS MAX`));
  if (g) out.push(dimH(X(g.leafFrom), X(g.leafTo), Y(d.levels.topMm) - 22, `GATE ${d.gate.widthMm}`));
  out.push(dimV(X(-pf / 2) - 30, gy, Y(d.heightMm), `${d.heightMm}`));
  if (d.levels.topMm !== d.heightMm) out.push(dimV(X(span + pf / 2) + 30, gy, Y(d.levels.topMm), `${d.levels.topMm}`, 'right'));
  out.push(dimV(X(span + pf / 2) + 30, gy, Y(-d.embedmentMm), `${d.embedmentMm} MIN`, 'right'));
  return out.join('');
}

// The section is drawn bigger than the elevation so its parts can be read,
// with the middle of the fence broken out: the top of it, a break, then the
// bottom and the footing. Y() takes millimetres above the ground.
const SEC_K = 0.35;
function breakScale(oy, embedmentMm, topMm) {
  const low = 300;
  const high = Math.max(low + 100, topMm - 420);
  const base = oy + 500;
  const lowTop = base - (low + embedmentMm) * SEC_K;
  const GAP = 26;
  const Y = mm => (mm <= low ? base - (mm + embedmentMm) * SEC_K
    : mm >= high ? lowTop - GAP - (mm - high) * SEC_K
      : lowTop - GAP * (mm - low) / (high - low));
  const inGap = (a, b) => a > low && b < high;
  const brk = (x1, x2) => {
    const y1 = lowTop - GAP + 6; const y2 = lowTop - 6;
    return `<rect x="${x1}" y="${y1 - 1}" width="${x2 - x1}" height="${y2 - y1 + 2}" fill="#fff"/>`
      + `<path d="M${x1} ${y1} L${(x1 + x2) / 2 - 6} ${y1} L${(x1 + x2) / 2} ${y1 - 6} L${(x1 + x2) / 2 + 6} ${y1 + 6} L${(x1 + x2) / 2 + 12} ${y1} L${x2} ${y1}" fill="none" stroke="${INK}" stroke-width="1"/>`
      + `<path d="M${x1} ${y2} L${(x1 + x2) / 2 - 6} ${y2} L${(x1 + x2) / 2} ${y2 - 6} L${(x1 + x2) / 2 + 6} ${y2 + 6} L${(x1 + x2) / 2 + 12} ${y2} L${x2} ${y2}" fill="none" stroke="${INK}" stroke-width="1"/>`;
  };
  return { Y, inGap, brk, gy: base - embedmentMm * SEC_K };
}

// What a batten, slat or paling is called on the drawing, and what holds it on.
// Two lines where it runs long, so it stays on the sheet.
function claddingLabel(d) {
  const fix = FIXING_WORDS[d.fixing] || FIXING_WORDS.nails;
  if (d.cladding === 'batten') return [`${d.board.widthMm}x${d.board.depthMm} battens at ${d.gapMm} gaps`, `2x ${fix} per batten per rail`];
  if (d.cladding === 'slat') return [`${d.board.widthMm}x${d.board.depthMm} slats at ${d.gapMm} gaps`, `2x ${fix} per slat per post`];
  return ['150x25 palings, 2x 65mm galv nails per rail'];
}

function timberSection(d, ox, oy) {
  // Cut through a bay, looking along the fence. Street side on the left.
  const out = [];
  const k = SEC_K;
  const { Y, inGap, brk, gy } = breakScale(oy, d.embedmentMm, d.levels.topMm);
  const cx = ox + 150;
  const X = mm => cx + mm * k;
  const alt = d.layout === 'alternating';
  const slat = d.cladding === 'slat';
  const between = d.railFix === 'between';
  const depth = d.post.depthMm;
  const bd = d.board.depthMm;
  // Post (behind the cut, dashed) and footing.
  const vr = (x, w, bottom, top, fill, extra = '') => rect(X(x), Y(top), w * k, Y(bottom) - Y(top), fill, extra);
  out.push(vr(-150, 300, -d.embedmentMm, 0, CONCRETE, 'stroke-dasharray="4 3"'));
  out.push(vr(-depth / 2, depth, -d.embedmentMm, d.levels.postTopMm, POST));
  const rails = d.rails > 0 ? railHeights(d).filter(rh => !inGap(rh, rh + 100)) : [];
  let palingX;
  if (slat) {
    // Slats fixed straight to the street face of the posts, no rails.
    palingX = -depth / 2 - bd;
    const rows = Math.ceil((d.heightMm + d.gapMm) / d.coverMm - 1e-9);
    for (let i = 0; i < rows; i++) {
      const y0 = i * d.coverMm;
      const y1 = Math.min(d.heightMm, y0 + d.board.widthMm);
      if (y1 <= y0 || inGap(y0, y1)) continue;
      out.push(vr(palingX, bd, y0, y1, TIMBER));
    }
  } else if (alt) {
    // Rails laid flat between the posts, 100 across, 50 high, flush with the
    // post faces; palings on the street side in this bay.
    for (const rh of rails) out.push(vr(-50, 100, rh, rh + 50, TIMBER));
    palingX = -depth / 2 - 25;
    out.push(vr(depth / 2, 25, 0, d.heightMm, 'none', `stroke="${MUTED}" stroke-dasharray="3 3"`));
  } else if (between) {
    // Rails cut between the posts on edge, flush with their street face;
    // the cladding on the rails and posts.
    for (const rh of rails) out.push(vr(-depth / 2, 50, rh, rh + 100, TIMBER));
    palingX = -depth / 2 - bd;
  } else {
    // Rails face-fixed to the street side of the post, palings on the rails.
    for (const rh of rails) out.push(vr(-depth / 2 - 50, 50, rh, rh + 100, TIMBER));
    palingX = -depth / 2 - 50 - bd;
  }
  if (!slat) out.push(vr(palingX, bd, 0, d.heightMm, TIMBER));
  if (d.cap === 'grooved') {
    const cw = GROOVED_CAP.widthMm;
    out.push(vr(palingX + 12.5 - cw / 2, cw, d.levels.topMm - GROOVED_CAP.depthMm, d.levels.topMm, POST));
    // The groove, with the paling 10 into it.
    out.push(vr(palingX, 25, d.levels.topMm - GROOVED_CAP.depthMm, d.levels.topMm - GROOVED_CAP.depthMm + GROOVED_CAP.grooveMm, 'none', `stroke="${MUTED}"`));
  }
  if (d.cap === 'flat') {
    const left = Math.min(palingX, -depth / 2);
    const right = alt ? depth / 2 + 25 : depth / 2;
    const w = Math.max(FLAT_CAP.widthMm, right - left);
    out.push(vr(left + (right - left - w) / 2, w, d.levels.topMm - FLAT_CAP.depthMm, d.levels.topMm, POST));
  }
  out.push(ground(X(-260), X(260), gy));
  out.push(brk(X(-260), X(260)));
  // Labels.
  const lx = X(240);
  const topLabel = d.cap === 'grooved' ? '65x35 grooved cap, palings 10 into groove'
    : d.cap === 'flat' ? `100x50 cap over posts${slat ? ' and slats' : `, rail and ${d.cladding === 'batten' ? 'battens' : 'palings'}`}` : 'No cap';
  const top = Y(d.levels.topMm);
  out.push(leader(X(palingX + bd / 2), Y(d.levels.topMm - 15), lx, top + 6, topLabel));
  const [cl1, cl2] = claddingLabel(d);
  out.push(leader(X(palingX + bd / 2), Y(d.heightMm - 250), lx, top + 46, cl1));
  if (cl2) out.push(text(lx + 4, top + 64, cl2, { size: 11 }));
  if (alt) out.push(leader(X(depth / 2 + 12), Y(d.heightMm - 330), lx, top + 74, 'Next bay\u2019s palings on the far side'));
  if (rails.length) {
    const topRail = rails[rails.length - 1];
    out.push(leader(alt ? X(0) : between ? X(-depth / 2 + 25) : X(-depth / 2 - 25), Y(topRail + (alt ? 25 : 50)), lx, top + 98,
      alt ? '100x50 rails laid flat between posts' : between ? '100x50 rails cut and fitted between posts' : '100x50 rails face-fixed to posts'));
    if (between) out.push(text(lx + 4, top + 116, '2x 100mm galv skew screws each rail end', { size: 11 }));
  }
  out.push(leader(X(depth / 2 - 8), Y(d.levels.postTopMm - 120), lx, top + 140,
    alt ? '100x75 post, top flush with palings'
      : slat ? `100x100 post, ${d.spacingMm} centres`
        : d.levels.palingTopMm === d.levels.postTopMm ? `100x100 post, top flush with ${d.cladding === 'batten' ? 'battens' : 'palings'}`
          : `100x100 post, top ${d.levels.palingTopMm - d.levels.postTopMm} below ${d.cladding === 'batten' ? 'battens' : 'palings'}`));
  if (slat) out.push(text(lx + 4, top + 158, 'Top flush with the top slat', { size: 11 }));
  out.push(leader(X(100), Y(-d.embedmentMm / 2), lx, Y(-d.embedmentMm / 2), `Concrete footing, ${d.embedmentMm} min in ground`));
  out.push(dimV(X(-260) + 8, Y(0), Y(-d.embedmentMm), `${d.embedmentMm}`));
  return out.join('');
}

function timberPlan(d, ox, oy, k) {
  // From above, two bays. Street side at the bottom.
  const out = [];
  const alt = d.layout === 'alternating';
  const slat = d.cladding === 'slat';
  const between = d.railFix === 'between';
  const pf = d.post.faceMm;
  const depth = d.post.depthMm;
  const bd = d.board.depthMm;
  const span = d.spacingMm * 2;
  const x0 = ox + 40;
  const cy = oy + 70;
  const X = mm => x0 + mm * k;
  const Y = mm => cy - mm * k;   // + is towards the back
  for (const px of [0, d.spacingMm, span]) out.push(rect(X(px - pf / 2), Y(depth / 2), pf * k, depth * k, POST));
  if (alt) {
    for (let b = 0; b < 2; b++) {
      out.push(rect(X(b * d.spacingMm + pf / 2), Y(50), (d.spacingMm - pf) * k, 100 * k, TIMBER));
    }
  } else if (between) {
    for (let b = 0; b < 2; b++) {
      out.push(rect(X(b * d.spacingMm + pf / 2), Y(-depth / 2 + 50), (d.spacingMm - pf) * k, 50 * k, TIMBER));
    }
  } else if (!slat) {
    out.push(rect(X(-pf / 2), Y(-depth / 2), (span + pf) * k, 50 * k, TIMBER));
  }
  const palingRow = (from, to, yFront) => {
    const n = Math.ceil((to - from) / d.coverMm - 1e-9);
    for (let i = 0; i < n; i++) {
      const x = from + i * d.coverMm;
      const w = Math.min(d.palingWidthMm, to - x + (d.gap === 'overlap' ? 50 : 0));
      // Overlapped palings sit in two layers, every other one forward.
      const lift = d.gap === 'overlap' && i % 2 ? -25 : 0;
      out.push(rect(X(x), Y(yFront + lift), w * k, bd * k, TIMBER));
    }
  };
  if (slat) {
    // From above, the top slat runs the length of the fence on the posts' face.
    out.push(rect(X(-pf / 2), Y(-depth / 2), (span + pf) * k, bd * k, TIMBER));
  } else if (alt) {
    palingRow(-pf / 2, d.spacingMm + pf / 2, -depth / 2);           // street side, bay one
    palingRow(d.spacingMm - pf / 2, span + pf / 2, depth / 2 + 25);  // far side, bay two
  } else {
    palingRow(-pf / 2, span + pf / 2, between ? -depth / 2 : -depth / 2 - 50);
  }
  out.push(text(X(span / 2), Y(-depth / 2 - 180), 'STREET SIDE', { size: 11, anchor: 'middle', fill: MUTED }));
  out.push(dimH(X(0), X(d.spacingMm), Y(depth / 2 + 120), `${d.spacingMm} CRS MAX`));
  const gapNote = d.cladding === 'batten' ? `Battens at ${d.gapMm} gaps`
    : slat ? `Slats laid across the posts, ${d.gapMm} gaps`
      : { butted: 'Palings butted', gap25: 'Palings at 25 gaps', overlap: 'Palings in two layers, lapped 50' }[d.gap];
  out.push(text(X(span + pf / 2) + 16, Y(0) + 4, gapNote, { size: 11 }));
  if (alt) out.push(text(X(span + pf / 2) + 16, Y(0) + 20, 'Palings swap sides each bay', { size: 11 }));
  return out.join('');
}

function timberNotes(d) {
  const alt = d.layout === 'alternating';
  const slat = d.cladding === 'slat';
  const fix = FIXING_WORDS[d.fixing] || FIXING_WORDS.nails;
  const railNote = slat ? 'No rails: the slats are fixed straight to the posts.'
    : alt ? `${d.rails} rails 100x50, cut and fixed between posts laid flat (100 horizontal), 2x 100mm galv skew screws each rail end.`
      : d.railFix === 'between' ? `${d.rails} rails 100x50, cut and fitted between the posts on edge, 2x 100mm galv skew screws each rail end.`
        : `${d.rails} rails 100x50 face-fixed to posts.`;
  const cladNote = d.cladding === 'batten'
    ? `Battens ${d.board.widthMm}x${d.board.depthMm}, ${d.gapMm} gaps, 2x ${fix} per batten per rail.`
    : slat ? `Slats ${d.board.widthMm}x${d.board.depthMm} laid horizontally, ${d.gapMm} gaps, 2x ${fix} per slat per post, joints on a post.`
      : `Palings 150x25, ${d.gap === 'gap25' ? '25 gaps' : d.gap === 'overlap' ? 'in two layers (back row at 50 gaps, front row over the gaps, lapped 50 each side)' : 'butted'}, 2x 65mm galv nails per paling per rail.`;
  const word = d.cladding === 'batten' ? 'battens' : slat ? 'slats' : 'palings';
  return [
    `Posts ${alt ? '100x75' : '100x100'} H4, ${d.embedmentMm} min in ground, concrete footing, ${d.spacingMm} centres max.`,
    railNote,
    cladNote,
    alt ? 'Palings nailed to the rails\u2019 50 edge, swapping sides each bay, covering the posts: no posts show from either side.'
      : slat ? 'Post tops flush with the top slat.'
        : d.levels.palingTopMm === d.levels.postTopMm ? `Post tops flush with the ${word}, under the cap.`
          : `Post tops cut ${d.levels.palingTopMm - d.levels.postTopMm} below the ${word}.`,
    d.cap === 'grooved' ? `65x35 grooved cap, palings 10 into the groove: top at ${d.levels.topMm}.`
      : d.cap === 'flat' ? `100x50 cap on top of ${alt ? 'posts, top rail' : 'posts'} and ${word}: top at ${d.levels.topMm}.`
        : 'No top cap.',
    'Heights from finished ground level. Check site levels and boundaries before setting out.',
  ];
}

// ── Other styles ────────────────────────────────────────────────────────────

function panelPattern(d, x, y, w, h) {
  const out = [];
  if (d.kind === 'chain_link') {
    for (let i = -h; i < w; i += 14) {
      out.push(line(Math.max(x, x + i), y + Math.max(0, -i), Math.min(x + w, x + i + h), y + Math.min(h, w - i), `stroke="${MUTED}" stroke-width="0.6"`));
      out.push(line(Math.max(x, x + i), y + h - Math.max(0, -i), Math.min(x + w, x + i + h), y + h - Math.min(h, w - i), `stroke="${MUTED}" stroke-width="0.6"`));
    }
  } else {
    // Slats or boards, horizontal.
    const step = d.kind === 'composite' ? 150 : 90;
    const n = Math.max(1, Math.floor(h / (step * d.k)));
    for (let i = 1; i < n; i++) out.push(line(x, y + i * (h / n), x + w, y + i * (h / n), `stroke="${MUTED}" stroke-width="0.8"`));
  }
  return out.join('');
}

function styleElevation(d, ox, oy, k) {
  const out = [];
  const pf = d.postMm;
  const g = d.gate ? gateBay(d, d.spacingMm, pf) : null;
  const span = g ? g.to : d.spacingMm * 2;
  const x0 = ox + 70;
  const gy = oy + (d.heightMm + 60) * k;
  const X = mm => x0 + mm * k;
  const Y = mm => gy - mm * k;
  for (const px of [0, d.spacingMm, span]) {
    out.push(rect(X(px - 150), Y(0), 300 * k, d.embedmentMm * k, CONCRETE, 'stroke-dasharray="4 3"'));
    out.push(rect(X(px - pf / 2), Y(d.heightMm + 20), pf * k, (d.heightMm + 20 + d.embedmentMm) * k, POST_METAL));
  }
  const fill = d.kind === 'composite' ? PANEL_BOARD : PANEL;
  const bays = g ? 1 : 2;
  for (let b = 0; b < bays; b++) {
    const px = X(b * d.spacingMm + pf / 2);
    const pw = (d.spacingMm - pf) * k;
    out.push(rect(px, Y(d.heightMm - 50), pw, (d.heightMm - 100) * k, fill));
    out.push(panelPattern({ ...d, k }, px, Y(d.heightMm - 50), pw, (d.heightMm - 100) * k));
  }
  if (g) {
    const lx = X(g.leafFrom); const lw = (g.leafTo - g.leafFrom) * k;
    out.push(rect(lx, Y(d.heightMm - 50), lw, (d.heightMm - 100) * k, fill, 'stroke-width="2"'));
    out.push(panelPattern({ ...d, k }, lx, Y(d.heightMm - 50), lw, (d.heightMm - 100) * k));
    for (const yy of [250, d.heightMm - 300]) out.push(rect(lx - 3, Y(yy + 20), 12, 40 * k + 2, HARDWARE));
    out.push(rect(lx + lw - 11, Y(d.heightMm / 2 + 40), 8, 80 * k, HARDWARE));
    out.push(dimH(X(g.leafFrom), X(g.leafTo), Y(d.heightMm) - 30, `GATE ${d.gate.widthMm}`));
  }
  out.push(ground(X(-600), X(span + 600), gy));
  out.push(dimH(X(0), X(d.spacingMm), Y(d.heightMm) - 30, `${d.spacingMm} CRS`));
  out.push(dimV(X(-pf / 2) - 30, gy, Y(d.heightMm), `${d.heightMm}`));
  out.push(dimV(X(span + pf / 2) + 30, gy, Y(-d.embedmentMm), `${d.embedmentMm} MIN`, 'right'));
  return out.join('');
}

function styleSection(d, ox, oy) {
  const out = [];
  const k = SEC_K;
  const { Y, brk, gy } = breakScale(oy, d.embedmentMm, d.heightMm + 20);
  const cx = ox + 150;
  const X = mm => cx + mm * k;
  const vr = (x, w, bottom, top, fill, extra = '') => rect(X(x), Y(top), w * k, Y(bottom) - Y(top), fill, extra);
  const pf = d.postMm;
  out.push(vr(-150, 300, -d.embedmentMm, 0, CONCRETE, 'stroke-dasharray="4 3"'));
  out.push(vr(-pf / 2, pf, -d.embedmentMm, d.heightMm + 20, POST_METAL, 'stroke-dasharray="5 3"'));
  out.push(vr(-12, 24, 50, d.heightMm - 50, d.kind === 'composite' ? PANEL_BOARD : PANEL));
  out.push(ground(X(-260), X(260), gy));
  out.push(brk(X(-260), X(260)));
  const lx = X(240);
  const top = Y(d.heightMm + 20);
  out.push(leader(X(0), Y(d.heightMm - 200), lx, top + 20, `${d.model ? `${d.model} ` : ''}panel${d.finish ? `, ${d.finish}` : ''}`));
  out.push(leader(X(pf / 2 - 5), Y(d.heightMm - 300), lx, top + 60, `${pf} post`));
  out.push(leader(X(100), Y(-d.embedmentMm / 2), lx, Y(-d.embedmentMm / 2), `Concrete footing, ${d.embedmentMm} min in ground`));
  return out.join('');
}

function stylePlan(d, ox, oy, k) {
  const out = [];
  const pf = d.postMm;
  const span = d.spacingMm * 2;
  const x0 = ox + 40;
  const cy = oy + 70;
  const X = mm => x0 + mm * k;
  const Y = mm => cy - mm * k;
  for (const px of [0, d.spacingMm, span]) out.push(rect(X(px - pf / 2), Y(pf / 2), pf * k, pf * k, POST_METAL));
  for (let b = 0; b < 2; b++) out.push(rect(X(b * d.spacingMm + pf / 2), Y(12), (d.spacingMm - pf) * k, 24 * k, d.kind === 'composite' ? PANEL_BOARD : PANEL));
  out.push(text(X(span / 2), Y(-200), 'STREET SIDE', { size: 11, anchor: 'middle', fill: MUTED }));
  out.push(dimH(X(0), X(d.spacingMm), Y(150), `${d.spacingMm} CRS`));
  return out.join('');
}

function styleNotes(d) {
  return [
    `${d.model ? `${d.model} panels` : `${d.styleLabel} panels`}${d.finish ? `, ${d.finish}` : ''}, ${d.spacingMm} post centres.`,
    `${d.postMm} posts, ${d.embedmentMm} min in ground, concrete footing.`,
    'Installed to the manufacturer\u2019s instructions.',
    'Heights from finished ground level. Check site levels and boundaries before setting out.',
  ];
}

// ── Colour ──────────────────────────────────────────────────────────────────

function shade(hex, f) {
  // f < 0 darker, f > 0 lighter.
  const n = parseInt(hex.slice(1), 16);
  const ch = [n >> 16, (n >> 8) & 255, n & 255].map(c => Math.round(f < 0 ? c * (1 + f) : c + (255 - c) * f));
  return `#${ch.map(c => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`;
}

// The views' timber or panel fills swapped for the colour picked (Kyle,
// 28/12/2026): the stain on a timber fence, the powder coat on metal.
function recolour(svg, d) {
  if (!d.colour) return svg;
  const c = d.colour.hex;
  const map = d.kind === 'timber'
    ? { [TIMBER]: c, [POST]: shade(c, -0.12), '#fbf5ea': shade(c, 0.6) }
    : { [PANEL]: c, [PANEL_BOARD]: c, [POST_METAL]: shade(c, -0.15) };
  let out = svg;
  for (const [from, to] of Object.entries(map)) out = out.split(`fill="${from}"`).join(`fill="${to}"`);
  return out;
}

// ── The sheet ───────────────────────────────────────────────────────────────

/**
 * The whole sheet as an SVG string.
 * opts: { dwgNo, date, logo (data URL), company, elevationOnly }
 * elevationOnly crops to the elevation, for a small picture of the fence.
 */
export function fenceDrawingSvg(picks, opts = {}) {
  const d = drawingInfo(picks);
  const timber = d.kind === 'timber';
  const tall = timber ? d.levels.topMm + d.embedmentMm + 80 : d.heightMm + d.embedmentMm + 100;
  // Elevation and section share a vertical scale, chosen so the taller fits.
  const k = Math.min(430 / tall, 760 / (d.spacingMm * 2 + 1400));
  const kPlan = Math.min(0.17, 700 / (d.spacingMm * 2 + 600));
  const date = opts.date || new Date().toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' });
  const notes = (timber ? timberNotes(d) : styleNotes(d)).slice();
  const extra = [];
  if (d.gate) extra.push(`Gate ${d.gate.widthMm} wide, hung on the fence posts, 10 clear each side; hinges and latch to suit.`);
  if (d.colour) extra.push(`Colour: ${d.colour.name || d.colour.hex}${timber ? ' stain' : ' powder coat'}. Shown as a guide only.`);
  notes.splice(notes.length - 1, 0, ...extra);

  const parts = [];
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`);
  parts.push(rect(20, 20, W - 40, H - 40, 'none', 'stroke-width="2"'));
  // Views.
  parts.push(viewTitle(40, 52, 'ELEVATION', 'From the street side'));
  parts.push(timber ? timberElevation(d, 40, 95, k) : styleElevation(d, 40, 95, k));
  parts.push(line(900, 30, 900, 590, `stroke="${MUTED}" stroke-dasharray="2 4"`));
  parts.push(viewTitle(920, 52, 'SECTION', 'Through a bay'));
  parts.push(timber ? timberSection(d, 920, 70) : styleSection(d, 920, 70));
  parts.push(line(30, 600, W - 30, 600, `stroke="${MUTED}" stroke-dasharray="2 4"`));
  parts.push(viewTitle(40, 628, 'PLAN', 'From above'));
  parts.push(timber ? timberPlan(d, 40, 655, kPlan) : stylePlan(d, 40, 655, kPlan));
  const views = recolour(parts.splice(0).join(''), d);
  parts.push(views);

  // Notes.
  const nx = 40;
  let ny = notes.length > 6 ? 790 : 812;
  parts.push(text(nx, ny, 'NOTES', { size: 13, weight: 'bold' }));
  notes.forEach((n, i) => { ny += 20; parts.push(text(nx, ny, `${i + 1}. ${n}`, { size: 11.5 })); });

  // Title block, bottom right.
  const tx = 960; const ty = 640; const tw = W - 20 - tx; const th = H - 20 - ty;
  parts.push(rect(tx, ty, tw, th, '#ffffff', 'stroke-width="1.5"'));
  parts.push(line(tx, ty + 70, tx + tw, ty + 70));
  parts.push(text(tx + 12, ty + 22, 'DRAWING', { size: 10, fill: MUTED }));
  // The name, wrapped to two lines if it runs long.
  const words = d.title.split(' ');
  const lines = ['']; for (const w of words) {
    const cur = lines[lines.length - 1];
    if ((`${cur} ${w}`).trim().length > 46 && cur) lines.push(w); else lines[lines.length - 1] = `${cur} ${w}`.trim();
  }
  lines.slice(0, 2).forEach((l, i) => parts.push(text(tx + 12, ty + 42 + i * 18, l, { size: 15, weight: 'bold' })));
  const row = (label, value, x, y) => text(x, y, label, { size: 10, fill: MUTED }) + text(x, y + 18, value, { size: 13, weight: 'bold' });
  parts.push(row('STANDARD', 'Standard', tx + 12, ty + 92));
  parts.push(row('UNITS', 'mm', tx + 110, ty + 92));
  parts.push(row('SCALE', 'NTS', tx + 175, ty + 92));
  parts.push(line(tx, ty + 120, tx + 260, ty + 120));
  const dwg = opts.dwgNo || 'FC-STD';
  parts.push(text(tx + 12, ty + 142, 'DWG NO.', { size: 10, fill: MUTED })
    + text(tx + 12, ty + 160, dwg, { size: dwg.length > 18 ? 10.5 : 13, weight: 'bold' }));
  parts.push(text(tx + 175, ty + 142, 'DATE', { size: 10, fill: MUTED }) + text(tx + 175, ty + 160, date, { size: 11, weight: 'bold' }));
  parts.push(line(tx + 260, ty + 70, tx + 260, ty + th));
  parts.push(line(tx, ty + 170, tx + 260, ty + 170));
  parts.push(text(tx + 12, ty + 192, opts.company || 'Dekker Group', { size: 12, weight: 'bold' }));
  parts.push(text(tx + 12, ty + 210, 'Drawn by the Fence calculator', { size: 10, fill: MUTED }));
  // Logo, bottom right.
  const lx = tx + 270; const ly = ty + 80; const lw = tw - 282; const lh = th - 92;
  if (opts.logo) {
    parts.push(`<image href="${esc(opts.logo)}" x="${lx}" y="${ly}" width="${lw}" height="${lh}" preserveAspectRatio="xMidYMid meet"/>`);
  } else {
    parts.push(text(lx + lw / 2, ly + lh / 2 + 8, opts.company || 'DEKKER', { size: 22, weight: 'bold', anchor: 'middle' }));
  }

  if (opts.elevationOnly) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="30 70 860 470" width="860" height="470"><rect x="0" y="0" width="${W}" height="${H}" fill="#fff"/>${views}</svg>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${parts.join('')}</svg>`;
}

/** A drawing number from the picks, so the same fence gets the same number. */
export function drawingNumber(picks) {
  const d = drawingInfo(picks);
  const g = d.gate ? `-G${d.gate.widthMm}` : '';
  if (d.kind === 'timber') {
    const cap = { none: 'NC', grooved: 'GC', flat: 'FC' }[d.cap];
    const rails = d.railFix === 'between' && d.layout !== 'alternating' ? '-RB' : '';
    if (d.cladding !== 'paling') {
      return `FC-${d.cladding === 'slat' ? 'TS' : 'TB'}-${d.heightMm}-${cap}-G${d.gapMm}-${d.fixing === 'screws' ? 'S' : 'N'}${rails}${g}`;
    }
    return `FC-${d.layout === 'alternating' ? 'ALT' : 'TP'}-${d.heightMm}-${cap}-${{ butted: 'B', gap25: 'G', overlap: 'O' }[d.gap]}${rails}${g}`;
  }
  return `FC-${{ aluminium: 'AL', chain_link: 'CL', composite: 'CP' }[d.kind] || 'X'}-${d.heightMm}-${d.spacingMm}${g}`;
}

/** The sheet as a PNG data URL, for the quote. Browser only. */
export function svgToPng(svg, width = 2100) {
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
