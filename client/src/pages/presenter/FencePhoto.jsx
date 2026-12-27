// Photo mode (Kyle, 28/12/2026): a photo of the yard with the fence drawn
// over it, so a customer sees it where it will stand.
//
// Take or pick a photo, tap where the fence meets the ground at each end, and
// drag the two top corners to its height. The fence is drawn in that frame in
// perspective: palings or slats, posts, a cap, a gate, in the colour picked.
// A guide for the eye, not a measurement. Saved to the job's photos or
// downloaded.
import { useEffect, useRef, useState } from 'react';

const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/**
 * look: { kind: 'timber'|style, colour (hex or null), cap, gap, layout,
 *         bays, gateBay (index or null), heightMm }
 */
export function drawFence(ctx, q, look) {
  // q: { bl, br, tl, tr } in canvas pixels.
  const at = (u, v) => lerp(lerp(q.bl, q.br, u), lerp(q.tl, q.tr, u), v);   // u along, v up
  const quad = (u0, u1, v0, v1, fill, stroke) => {
    const a = at(u0, v0); const b = at(u1, v0); const c = at(u1, v1); const d = at(u0, v1);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
  };
  const timber = look.kind === 'timber';
  const base = look.colour || (timber ? '#d9b98c' : look.kind === 'composite' ? '#8b8178' : '#2b2b2b');
  const post = shade(base, -0.25);
  const bays = Math.max(1, Math.min(12, look.bays || 4));
  const lenMm = bays * 2000;
  ctx.save();
  ctx.globalAlpha = 0.94;
  for (let b = 0; b < bays; b++) {
    const u0 = b / bays; const u1 = (b + 1) / bays;
    if (look.gateBay === b) {
      // A gate: the leaf a little off the ground, with its brace.
      quad(u0 + 0.004, u1 - 0.004, 0.04, timber ? 0.97 : 0.93, shade(base, 0.08), shade(base, -0.4));
      const a = at(u0 + 0.01, 0.12); const c = at(u1 - 0.01, 0.85);
      ctx.strokeStyle = shade(base, -0.35); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); ctx.stroke();
      continue;
    }
    if (timber) {
      const cover = look.gap === 'gap25' ? 175 : look.gap === 'overlap' ? 100 : 150;
      const width = 150;
      const n = Math.ceil(2000 / cover);
      for (let i = 0; i < n; i++) {
        const s = u0 + ((i * cover) / lenMm);
        const e = Math.min(u1, s + width / lenMm);
        const tone = i % 2 && look.gap === 'overlap' ? shade(base, 0.1) : (i % 3 === 0 ? shade(base, -0.05) : base);
        quad(s, e, 0, 1, tone, shade(base, -0.3));
      }
    } else {
      quad(u0, u1, 0.03, 0.97, base, shade(base, -0.3));
      const lines = look.kind === 'chain_link' ? 0 : look.kind === 'composite' ? 10 : 16;
      ctx.strokeStyle = shade(base, look.colour && luminance(base) < 0.3 ? 0.25 : -0.2); ctx.lineWidth = 1;
      for (let i = 1; i < lines; i++) {
        const v = 0.03 + (0.94 * i) / lines;
        const a = at(u0, v); const c = at(u1, v);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); ctx.stroke();
      }
      if (look.kind === 'chain_link') {
        ctx.strokeStyle = shade(base, 0.4);
        for (let i = 0; i <= 20; i++) {
          const a = at(u0 + ((u1 - u0) * i) / 20, 0.03); const c = at(Math.min(u1, u0 + ((u1 - u0) * (i + 4)) / 20), 0.97);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); ctx.stroke();
        }
      }
    }
  }
  // Posts: hidden behind the palings on a timber fence except at the ends.
  const postW = timber ? 100 / lenMm : 65 / lenMm;
  for (let b = 0; b <= bays; b++) {
    const u = b / bays;
    if (timber && b > 0 && b < bays && look.gateBay !== b && look.gateBay !== b - 1) continue;
    quad(Math.max(0, u - postW / 2), Math.min(1, u + postW / 2), 0, timber ? 0.98 : 1.03, post, shade(post, -0.3));
  }
  if (timber && look.cap && look.cap !== 'none') {
    const capTop = look.cap === 'flat' ? 1.04 : 1.025;
    for (let b = 0; b < bays; b++) if (look.gateBay !== b) quad(b / bays - postW / 2, (b + 1) / bays + postW / 2, 0.99, capTop, post, shade(post, -0.3));
  }
  ctx.restore();
}

function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [n >> 16, (n >> 8) & 255, n & 255].map(c => Math.round(f < 0 ? c * (1 + f) : c + (255 - c) * f));
  return `#${ch.map(c => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`;
}
function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) / 255;
}

// A phone photo is huge: drawn at most this wide.
const MAX_W = 1600;

export default function FencePhoto({ look, jobId, api, onClose }) {
  const canvasRef = useRef(null);
  const [img, setImg] = useState(null);
  const [pts, setPts] = useState([]);       // ground taps, then the frame
  const [q, setQ] = useState(null);
  const [drag, setDrag] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  function load(file) {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => { setImg(im); setPts([]); setQ(null); setMsg(''); };
    im.onerror = () => setMsg('That photo could not be opened.');
    im.src = url;
  }

  // Draw, with the handles on screen; without them for the picture kept.
  function paint(handles) {
    const c = canvasRef.current;
    if (!c || !img) return;
    const scale = Math.min(1, MAX_W / img.width);
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    if (q) drawFence(ctx, q, look);
    const dot = (p, label) => {
      ctx.fillStyle = '#2563eb'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(p.x, p.y, 11, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (label) { ctx.fillStyle = '#fff'; ctx.font = 'bold 12px Arial'; ctx.textAlign = 'center'; ctx.fillText(label, p.x, p.y + 4); }
    };
    if (!handles) return;
    if (q) ['bl', 'br', 'tl', 'tr'].forEach(k => dot(q[k]));
    else pts.forEach((p, i) => dot(p, String(i + 1)));
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => paint(true), [img, pts, q, look]);
  function picture(type, quality) {
    paint(false);
    const url = canvasRef.current.toDataURL(type, quality);
    paint(true);
    return url;
  }

  const toCanvas = e => {
    const c = canvasRef.current; const box = c.getBoundingClientRect();
    const t = e.touches?.[0] || e;
    return { x: (t.clientX - box.left) * (c.width / box.width), y: (t.clientY - box.top) * (c.height / box.height) };
  };
  function down(e) {
    if (!img) return;
    const p = toCanvas(e);
    if (q) {
      const hit = ['bl', 'br', 'tl', 'tr'].find(k => Math.hypot(q[k].x - p.x, q[k].y - p.y) < 28 * (canvasRef.current.width / canvasRef.current.getBoundingClientRect().width));
      if (hit) { setDrag(hit); e.preventDefault(); }
      return;
    }
    const next = [...pts, p];
    if (next.length < 2) { setPts(next); return; }
    // The two ground points, left to right; the top starts a third of the
    // way up the photo's height, to be dragged to where it really comes.
    const [a, b] = next[0].x <= next[1].x ? next : [next[1], next[0]];
    const rise = Math.max(60, Math.abs(b.x - a.x) * 0.22);
    setQ({ bl: a, br: b, tl: { x: a.x, y: a.y - rise }, tr: { x: b.x, y: b.y - rise } });
    setPts([]);
  }
  function move(e) {
    if (!drag || !q) return;
    e.preventDefault();
    setQ(cur => ({ ...cur, [drag]: toCanvas(e) }));
  }
  const up = () => setDrag(null);

  async function save() {
    if (!q || !jobId) return;
    setBusy(true); setMsg('');
    try {
      const dataUrl = picture('image/jpeg', 0.86);
      await api.post(`/jobs/${jobId}/attachments`, {
        filename: `Fence on the photo ${new Date().toLocaleDateString('en-NZ')}.jpg`,
        mime_type: 'image/jpeg', data_base64: dataUrl, category: 'pre_install',
      });
      setMsg('Saved to the job\u2019s photos.');
    } catch (e) {
      setMsg(e.response?.data?.error || 'Could not save it to the job.');
    } finally { setBusy(false); }
  }
  function download() {
    const a = document.createElement('a');
    a.href = picture('image/jpeg', 0.9);
    a.download = 'fence-on-the-photo.jpg';
    a.click();
  }

  return (
    <div role="dialog" aria-label="Fence on a photo" style={{
      position: 'fixed', inset: 0, zIndex: 70, background: '#0f172a', color: '#fff',
      display: 'flex', flexDirection: 'column',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 16 }}>Fence on a photo</strong>
        <span style={{ fontSize: 13, color: '#cbd5e1', flex: 1, minWidth: 200 }}>
          {!img ? 'Take a photo of where the fence goes, or pick one.'
            : !q ? (pts.length ? 'Now tap where the other end meets the ground.' : 'Tap where one end of the fence meets the ground.')
              : 'Drag the corners: the top two to the fence\u2019s height.'}
        </span>
        <label style={btn(true)}>
          {img ? 'Another photo' : 'Take or pick a photo'}
          <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }}
            onChange={e => load(e.target.files?.[0])} />
        </label>
        {q && <button type="button" style={btn()} onClick={() => setQ(null)}>Place again</button>}
        {q && jobId && <button type="button" style={btn(true)} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save to the job'}</button>}
        {q && <button type="button" style={btn()} onClick={download}>Download</button>}
        <button type="button" style={btn()} onClick={onClose}>Close</button>
      </div>
      {msg && <div style={{ padding: '0 14px 8px', fontSize: 13, color: '#fde68a' }}>{msg}</div>}
      <div style={{ flex: 1, overflow: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 10 }}>
        {img
          ? <canvas ref={canvasRef} data-testid="fence-photo"
            style={{ maxWidth: '100%', maxHeight: '100%', touchAction: 'none', cursor: q ? 'grab' : 'crosshair' }}
            onMouseDown={down} onMouseMove={move} onMouseUp={up} onMouseLeave={up}
            onTouchStart={down} onTouchMove={move} onTouchEnd={up} />
          : <p style={{ color: '#94a3b8' }}>No photo yet.</p>}
      </div>
    </div>
  );
}

function btn(primary) {
  return {
    padding: '9px 14px', fontSize: 14, fontWeight: 600, borderRadius: 9, cursor: 'pointer',
    border: primary ? 'none' : '1.5px solid #475569', background: primary ? '#2563eb' : 'transparent', color: '#fff',
  };
}
