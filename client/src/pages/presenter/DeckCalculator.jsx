import { useState, useEffect, useMemo, useRef } from 'react';
import api from '../../lib/api';
import RunPlanner from '../../components/plan/RunPlanner';
import usePlan from '../../components/plan/usePlan';
import { quoteFromBom } from '../../components/calc/bomToQuote';
import { usePresenterQuote, addToQuote } from './presenterQuote';
import { deckOnPlan } from './CompositeDeckCalculator';
import { COLOURS } from './deckPlan';
import { readDeckSpec, deckTakeOff, priceDeck, deckWording, ekodeckProducts } from './deckBuild';
import { deckDrawingSvg, deckSvgToPng } from './deckDrawing';
import styles from './SalesPresenter.module.css';
import own from './UrbanFenceCalculator.module.css';
import deckCss from './CompositeDeckCalculator.module.css';
import css from './DeckCalculator.module.css';

// The whole deck (Kyle, 29/12/2026), built on the composite deck calculator:
// draw it, pick the decking (any kind on the Price List, not only Ekodeck),
// say how high it is, and the joists, bearers and piles are worked out under
// it. Two views of the same plan, decking and joists or bearers and piles,
// and a technical drawing with both that goes on the quote with the price.
//
// How we build (spans, spacings, sizes, which product is which) is in
// Presenter Setup › Deck calculator, not in here.

const DESIGNS = [
  { key: 'none', label: 'Outline only', why: 'Just the shape, nothing laid yet' },
  { key: 'plain', label: 'Plain', why: 'Boards wall to wall' },
  { key: 'frame', label: 'Picture frame', why: 'A board round the edge' },
];
const VIEWS = [
  ['deck', 'Decking & joists'],
  ['frame', 'Bearers & piles'],
];
const money = c => (c / 100).toLocaleString('en-NZ', { style: 'currency', currency: 'NZD' });

/** Bearers and piles on the plan, from the same take-off that priced them. */
function frameOnPlan(take) {
  return ({ unit }) => {
    if (!take) return null;
    const L = take.deck.layout; const F = take.frame;
    const ax = F.axis === 'x';
    const jw = Math.max(L.joistWidthM, 0.04);
    const pile = Math.max(F.pileSizeM, unit / 3);
    return (
      <g>
        <polygon points={L.outline.map(p => `${p.x},${p.y}`).join(' ')} fill="#fff" />
        <g fill="#cbd5e1">
          {L.joists.map((j, i) => j.spans.map((s, k) => (
            <rect key={`${i}-${k}`}
              x={ax ? j.at - jw / 2 : s.from} y={ax ? s.from : j.at - jw / 2}
              width={ax ? jw : s.to - s.from} height={ax ? s.to - s.from : jw} />
          )))}
        </g>
        <g fill="#8b5e34" data-bearers>
          {F.bearers.map((b, i) => b.spans.map((s, k) => (
            <rect key={`${i}-${k}`}
              x={ax ? s.from : b.at - F.bearerWidthM / 2} y={ax ? b.at - F.bearerWidthM / 2 : s.from}
              width={ax ? s.to - s.from : F.bearerWidthM} height={ax ? F.bearerWidthM : s.to - s.from} />
          )))}
        </g>
        <g data-piles>
          {F.piles.map((p, i) => (
            <rect key={i} x={p.x - pile / 2} y={p.y - pile / 2} width={pile} height={pile}
              fill={p.braced ? '#dc2626' : '#111827'} stroke="#fff" strokeWidth={unit / 20}>
              <title>{`Pile ${i + 1}: ${p.aboveMm}mm above ground${p.stockMm ? `, ${p.stockMm / 1000}m pile` : ''}${p.braced ? ', braced' : ''}`}</title>
            </rect>
          ))}
        </g>
      </g>
    );
  };
}

export default function DeckCalculator({ jobId = null, onPick, onQuantityChange, plan: heldPlan, onPlanChange }) {
  const [spec, setSpec] = useState(() => readDeckSpec(null));
  const [products, setProducts] = useState([]);
  const [logo, setLogo] = useState(null);
  const [boardKey, setBoardKey] = useState('ekodeck');
  const [colour, setColour] = useState(COLOURS[2].key);
  const [design, setDesign] = useState('plain');
  const [boardsAcross, setBoardsAcross] = useState(true);
  const [heightNear, setHeightNear] = useState('450');
  const [heightFar, setHeightFar] = useState('');
  const [joistSize, setJoistSize] = useState('');
  const [bearerSize, setBearerSize] = useState('');
  const [view, setView] = useState('deck');
  const [layers, setLayers] = useState({ boards: true, joists: true, clips: false });
  const [sheet, setSheet] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [made, setMade] = useState(null);
  const quoteCtx = usePresenterQuote();
  const quoteTarget = useRef(null);
  const { points, closed, shapes, activeId, setShapes, setActiveShape } = usePlan(heldPlan, onPlanChange);

  useEffect(() => {
    Promise.all([
      api.get('/settings/deck').then(r => r.data).catch(() => ({})),
      api.get('/products').then(r => r.data).catch(() => []),
    ]).then(([stored, list]) => {
      const s = readDeckSpec(stored);
      setSpec(s); setProducts(list);
      setBoardKey(k => (s.boards.some(b => b.key === k) ? k : s.boards[0]?.key));
    });
    api.get('/settings/themes').then(r => {
      const list = (r.data || []).filter(t => !t.archived);
      const t = list.find(x => x.isDefault) || list[0];
      if (t?.logoBase64) setLogo(t.logoBase64);
    }).catch(() => {});
  }, []);

  const board = spec.boards.find(b => b.key === boardKey) || spec.boards[0];
  const take = useMemo(() => (design === 'none' ? null : deckTakeOff({
    points, closed, spec, boardKey, design, boardsAcross,
    heightNearMm: Number(heightNear) || 0,
    heightFarMm: heightFar === '' ? null : Number(heightFar) || 0,
    joistSize: joistSize || null, bearerSize: bearerSize || null,
  })), [points, closed, spec, boardKey, design, boardsAcross, heightNear, heightFar, joistSize, bearerSize]);
  const priced = useMemo(() => priceDeck({ take, spec, products, colourKey: colour }), [take, spec, products, colour]);
  const eko = board?.kind === 'ekodeck' ? ekodeckProducts(products, colour) : null;

  useEffect(() => { onQuantityChange?.(take ? take.areaM2 : 0); }, [take, onQuantityChange]);
  useEffect(() => { setMade(null); }, [take]);

  function drawn({ points: next, closed: shut, objects }) {
    setActiveShape({ points: next, closed: shut, ...(objects ? { objects } : {}) });
  }
  const name = take ? `Deck, ${take.areaM2}m², ${board.kind === 'ekodeck' && eko ? `Ekodeck ${eko.colour.name}` : board.label}` : '';
  const svgFor = () => deckDrawingSvg(take, { logo, title: name });

  async function toQuote(asQuote) {
    if (!take || !priced || !jobId) return;
    setBusy(asQuote ? 'quote' : 'proposal'); setErr('');
    const drawing = await deckSvgToPng(svgFor()).catch(() => null);
    const opts = {
      jobId, name, lines: priced.lines, labour: priced.labour, drawing,
      quoteWording: deckWording({ take, priced, colourName: eko?.colour.name }),
    };
    try {
      if (!asQuote) {
        await quoteFromBom(api, { ...opts, asQuote: false });
        setMade('Saved as a proposal on the job');
      } else {
        const went = await addToQuote(api, quoteFromBom, opts, { targetRef: quoteTarget, ctx: quoteCtx });
        if (went === 'navigated') return;
        setMade('Added to the quote');
      }
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not put this on a quote');
    } finally { setBusy(''); }
  }

  const heightNote = take ? `${take.stackMm}mm of decking, joist and bearer` : '';

  return (
    <div className={own.page}>
      <div className={own.planPane}>
        <div className={css.views} role="tablist" aria-label="Drawing view">
          {VIEWS.map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={view === k}
              className={view === k ? css.viewOn : css.view} onClick={() => setView(k)} disabled={!take}>
              {label}
            </button>
          ))}
          {take && <button type="button" className={css.sheetBtn} onClick={() => setSheet(svgFor())}>Technical drawing</button>}
        </div>
        <RunPlanner
          points={points} closed={closed} onChange={drawn}
          shapes={shapes} activeId={activeId} onShapes={setShapes}
          colour="#111827" fill showArea minSpanM={8}
          overlay={view === 'frame' ? frameOnPlan(take) : deckOnPlan({ plan: take?.deck || null, layers })}
          hint="Press and drag out the first edge of the deck. Carry on round, finish on the corner you started at to close it, and type over any measurement to make it exact."
        />
        {take && view === 'frame' && (
          <p className={deckCss.legend}>
            <span className={css.keyBearer} /> Bearer {take.bearer.size}
            <span className={css.keyPile} /> Pile
            {take.piles.braced > 0 && <><span className={css.keyBraced} /> Braced pile</>}
          </p>
        )}
      </div>

      <div className={own.sidePane}>
        <h3 className={css.step}>Decking</h3>
        <div className={css.boards} role="radiogroup" aria-label="Decking">
          {spec.boards.map(b => (
            <button key={b.key} type="button" role="radio" aria-checked={b.key === boardKey}
              className={b.key === boardKey ? deckCss.designOn : deckCss.design} onClick={() => setBoardKey(b.key)}>
              <strong>{b.label}</strong><em>{b.sub || `${b.widthMm} x ${b.thicknessMm}`}</em>
            </button>
          ))}
        </div>
        {board?.kind === 'ekodeck' && (
          <div className={deckCss.colours} role="radiogroup" aria-label="Board colour">
            {COLOURS.map(c => (
              <button key={c.key} type="button" role="radio" aria-checked={c.key === colour}
                className={c.key === colour ? deckCss.colourOn : deckCss.colour} onClick={() => setColour(c.key)} title={c.name}>
                <img src={`/ekodeck/${c.key}.jpg`} alt="" loading="lazy" />
                <span className={deckCss.chipLight}>{c.name}</span>
              </button>
            ))}
          </div>
        )}

        <h3 className={css.step}>Layout</h3>
        <div className={deckCss.designs} role="radiogroup" aria-label="Decking design">
          {DESIGNS.map(d => (
            <button key={d.key} type="button" role="radio" aria-checked={design === d.key}
              className={design === d.key ? deckCss.designOn : deckCss.design} onClick={() => setDesign(d.key)}>
              <strong>{d.label}</strong><em>{d.why}</em>
            </button>
          ))}
        </div>
        <div className={`${styles.calcGrid} ${own.grid}`}>
          <div className={styles.calcField}>
            <label htmlFor="dk-dir">Board direction</label>
            <select id="dk-dir" value={boardsAcross ? 'h' : 'v'} onChange={e => setBoardsAcross(e.target.value === 'h')}>
              <option value="h">Across the plan</option>
              <option value="v">Up the plan</option>
            </select>
          </div>
          {view === 'deck' && (
            <div className={styles.calcField}>
              <label>Show</label>
              <div className={deckCss.layers}>
                {[['boards', 'Boards'], ['joists', 'Joists'], ['clips', 'Fixings']].map(([k, label]) => (
                  <label key={k} className={deckCss.layer}>
                    <input type="checkbox" checked={layers[k]} disabled={!take}
                      onChange={e => setLayers(l => ({ ...l, [k]: e.target.checked }))} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>

        <h3 className={css.step}>Height and frame</h3>
        <div className={`${styles.calcGrid} ${own.grid}`}>
          <div className={styles.calcField}>
            <label htmlFor="dk-near">Deck height, top of plan (mm)</label>
            <input id="dk-near" inputMode="numeric" value={heightNear} onChange={e => setHeightNear(e.target.value.replace(/[^\d]/g, ''))} />
          </div>
          <div className={styles.calcField}>
            <label htmlFor="dk-far">At the bottom, if the ground falls (mm)</label>
            <input id="dk-far" inputMode="numeric" placeholder="Same" value={heightFar} onChange={e => setHeightFar(e.target.value.replace(/[^\d]/g, ''))} />
          </div>
          <div className={styles.calcField}>
            <label htmlFor="dk-joist">Joists</label>
            <select id="dk-joist" value={joistSize || spec.defaultJoist} onChange={e => setJoistSize(e.target.value)}>
              {spec.joists.map(j => <option key={j.size} value={j.size}>{j.size} (spans {(j.maxSpanMm / 1000).toFixed(1)}m)</option>)}
            </select>
          </div>
          <div className={styles.calcField}>
            <label htmlFor="dk-bearer">Bearers</label>
            <select id="dk-bearer" value={bearerSize || spec.defaultBearer} onChange={e => setBearerSize(e.target.value)}>
              {spec.bearers.map(b => <option key={b.size} value={b.size}>{b.size} (piles up to {(b.maxSpanMm / 1000).toFixed(1)}m)</option>)}
            </select>
          </div>
        </div>
        {take && <p className={css.hint}>Height is to the top of the decking; {heightNote} sits above the piles.</p>}

        {take ? (
          <div className={styles.calcResult} aria-label="Take-off">
            <div className={styles.calcResultRow}><span>Deck</span><strong>{take.areaM2} m² · {take.perimeterM}m round</strong></div>
            <div className={styles.calcResultRow}><span>Bearers</span><strong>{take.bearers.count} lines, {take.bearers.spacingMm}mm apart</strong></div>
            <div className={styles.calcResultRow}><span>Piles</span><strong>{take.piles.count}, up to {take.piles.spacingMm}mm apart</strong></div>
            {take.warnings.map(w => <div key={w} className={deckCss.warn} role="note">{w}</div>)}
            <table className={css.lines}>
              <tbody>
                {priced.lines.map(l => (
                  <tr key={l.key} className={l.product ? '' : css.missing}>
                    <td>{l.label}{!l.product && <em> · not on the Price List yet</em>}</td>
                    <td className={css.num}>{l.qty}</td>
                    <td className={css.num}>{l.product ? money(l.total) : '—'}</td>
                  </tr>
                ))}
                {priced.labour.map(l => (
                  <tr key={l.label} className={l.charge ? '' : css.missing}>
                    <td>{l.label}{!l.charge && <em> · no rate set</em>}</td>
                    <td className={css.num}>{l.quantity}</td>
                    <td className={css.num}>{l.charge ? money(Math.round(l.quantity * l.charge)) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(priced.missing.length > 0 || priced.noLabour) && (
              <div className={styles.calcNote}>
                {priced.missing.length > 0 && `${priced.missing.length} part${priced.missing.length === 1 ? ' has' : 's have'} no Price List product picked. `}
                {priced.noLabour && 'No labour rates are set. '}
                Set them in Presenter Setup › Deck calculator. The quantities are right either way.
              </div>
            )}
            <div className={styles.calcResultRow}><span>Total (inc GST)</span><strong className={styles.calcTotal}>{money(priced.incGst)}</strong></div>
            {jobId ? (
              <div className={css.actions}>
                <button type="button" className={styles.addToJobBtn} disabled={!!busy} onClick={() => toQuote(true)}>
                  {busy === 'quote' ? 'Adding…' : 'Add to quote'}
                </button>
                <button type="button" className={css.secondary} disabled={!!busy} onClick={() => toQuote(false)}>
                  {busy === 'proposal' ? 'Saving…' : 'Save as a proposal'}
                </button>
              </div>
            ) : onPick ? (
              <button type="button" className={styles.addToJobBtn}
                onClick={() => priced.lines.filter(l => l.product).forEach(l => onPick({ ...l.product, quantity: l.qty }))}>
                + Add the materials
              </button>
            ) : null}
            {!jobId && <p className={css.hint}>Open the presenter from a job to put the deck on its quote with the drawing.</p>}
            {made && <p className={css.done} role="status">{made}</p>}
            {err && <p className={css.err} role="alert">{err}</p>}
          </div>
        ) : (
          <div className={own.empty}>
            {design === 'none' ? 'Pick a layout to lay the deck in the outline'
              : closed ? 'The outline is not big enough for a deck yet'
                : 'Draw the deck, finishing on the corner you started at'}
          </div>
        )}
      </div>

      {sheet && (
        <div className={css.sheetOverlay} role="dialog" aria-label="Technical drawing" onClick={() => setSheet(null)}>
          <div className={css.sheet} onClick={e => e.stopPropagation()}>
            <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(sheet)}`} alt="Deck technical drawing" />
            <div className={css.sheetBar}>
              <a href={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(sheet)}`} download={`${name || 'deck'}.svg`}>Download</a>
              <button type="button" onClick={() => setSheet(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
