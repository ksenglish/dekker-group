import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import api from '../../lib/api';
import StepFlow, { visibleSteps, reachedThrough } from '../../components/calc/StepFlow';
import CalcResult from '../../components/calc/CalcResult';
import { quoteFromBom } from '../../components/calc/bomToQuote';
import { usePresenterQuote, addToQuote } from './presenterQuote';
import { combineWording } from './palingFence';
import { deckSvgToPng } from './deckDrawing';
import {
  readWallSpec, wallTakeOff, priceWall, wallWording, wallOrder, wallLineProduct,
  wallDemolishLine, wallBins, wallDisposalLine, wallPaintLine, wallSculptLine, wallLawnLine,
  SURCHARGES, CONSENT_WARNING, postFor, postLengthFor,
} from './retainingWall';
import { wallDrawingSvg } from './retainingDrawing';
import wiz from './PalingFenceWizard.module.css';
import css from './DeckCalculator.module.css';

// A timber pole retaining wall (Kyle, 30/12/2026), asked a question at a time
// down the page like the fence and deck calculators, with the technical
// drawing beside it. Its length and height pick the post, the post length
// and the rails; drainage behind it follows. Taking an old wall out, a skip
// bin, painting, land sculpting and new lawn are each their own line.
//
// Over 1.5m, or with a driveway, building or slope above it, it says the
// wall may need council consent and an engineered design.
//
// How it's built and what each part is on the Price List: Presenter Setup ›
// Retaining Wall Calculator.

const money = cents => (cents / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = v => Math.round(v * 100) / 100;
const one = (unit, n) => (n === 1 ? ({ lengths: 'length', boxes: 'box', coils: 'coil', rolls: 'roll', screws: 'screw', posts: 'post', bags: 'bag' }[unit] || unit) : unit);

export default function RetainingWallCalculator({ jobId = null, onPick, onQuantityChange }) {
  const [spec, setSpec] = useState(() => readWallSpec(null));
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [logo, setLogo] = useState(null);
  const [answers, setAnswers] = useState({});
  const [sheet, setSheet] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [made, setMade] = useState(null);
  const quoteCtx = usePresenterQuote();
  const quoteTarget = useRef(null);

  useEffect(() => {
    Promise.all([
      api.get('/settings/retaining-wall').then(r => r.data).catch(() => ({})),
      api.get('/products').then(r => r.data).catch(() => []),
    ]).then(([stored, list]) => { setSpec(readWallSpec(stored)); setProducts(list); })
      .finally(() => setLoading(false));
    api.get('/settings/themes').then(r => {
      const list = (r.data || []).filter(t => !t.archived);
      const t = list.find(x => x.isDefault) || list[0];
      if (t?.logoBase64) setLogo(t.logoBase64);
    }).catch(() => {});
  }, []);

  const setAnswer = useCallback((id, value) => {
    setMade(null);
    setAnswers(a => {
      const next = { ...a, [id]: value };
      // A new height asks the post again.
      if (id === 'height' && a.height !== value) delete next.post;
      if (id === 'demolish' && !value) { delete next.oldWall; delete next.dispose; }
      if (id === 'oldWall') delete next.dispose;
      if (id === 'sculpt' && !value) delete next.sculptM2;
      if (id === 'lawn' && !value) delete next.lawnM2;
      return next;
    });
  }, []);

  const lengthM = Number(answers.length) || 0;
  const heightMm = Number(answers.height) || 0;
  const faceM2 = r2(lengthM * heightMm / 1000);
  const consent = (heightMm > spec.rules.consentOverMm) || (answers.surcharge && answers.surcharge !== 'none');

  const steps = useMemo(() => {
    const oldM2 = Number(answers.oldWall?.m2) || 0;
    const bins = oldM2 ? wallBins({ m2: oldM2, spec }) : null;
    const rateHint = (cfg, unit, what) => (cfg.productId
      ? `Its own line on the quote, priced from the Price List product set up for ${what}.`
      : cfg.perM2 > 0 ? `$${money(Math.round(cfg.perM2 * 100))} a ${unit}, its own line on the quote.`
        : `Its own line on the quote. Set the rate or pick a product in Presenter Setup.`);
    return [
      {
        id: 'length',
        question: 'How long is the wall?',
        hint: 'Along the face, in metres.',
        kind: 'custom',
        render: ({ value, set }) => <NumberAsk value={value} set={set} unit="m" label="Wall length" step="0.1" />,
      },
      {
        id: 'height',
        question: 'How high is the wall?',
        hint: `From the ground in front to the top of the wall, at its highest. Up to ${spec.rules.consentOverMm}mm is what we build without consent.`,
        kind: 'custom',
        render: ({ value, set }) => <NumberAsk value={value} set={set} unit="mm" label="Wall height" step="50" whole
          warn={v => (v > spec.rules.consentOverMm ? CONSENT_WARNING : '')} />,
      },
      {
        id: 'surcharge',
        question: 'Anything on the ground above it?',
        hint: 'A driveway, a building or a slope above a wall pushes harder on it.',
        kind: 'choice',
        options: SURCHARGES.map(s => ({ value: s.key, label: s.label, sub: s.sub, node: <WallGlyph above={s.key} /> })),
      },
      {
        id: 'post',
        question: 'Posts and rails',
        hint: 'Worked out from the height. Check it and carry on, or pick another post.',
        kind: 'custom',
        render: ({ value, set }) => <PostAsk value={value} set={set} spec={spec} lengthM={lengthM} heightMm={heightMm} />,
      },
      {
        id: 'paint',
        question: 'Painting or staining?',
        hint: rateHint(spec.painting, 'square metre of wall face', 'painting'),
        kind: 'choice',
        options: [
          { value: false, label: 'No', sub: 'Left natural', node: <WallGlyph /> },
          { value: true, label: 'Yes', sub: faceM2 ? `${faceM2}m² of wall face` : 'The face of the wall', node: <WallGlyph stained /> },
        ],
      },
      {
        id: 'demolish',
        question: 'Demolishing an existing retaining wall?',
        hint: rateHint(spec.demolition, 'square metre of wall face', 'demolition'),
        kind: 'choice',
        options: [
          { value: true, label: 'Yes', sub: 'An old wall comes out first', node: <WallGlyph old /> },
          { value: false, label: 'No', sub: 'Nothing to take out', node: <WallGlyph none /> },
        ],
      },
      {
        id: 'oldWall',
        when: a => a.demolish === true,
        question: 'How big is the old wall?',
        hint: 'Its length and height. It starts at the new wall\u2019s size.',
        kind: 'custom',
        render: ({ value, set }) => <OldWallSize value={value} set={set} startL={lengthM} startH={heightMm} />,
      },
      {
        id: 'dispose',
        when: a => a.demolish === true,
        question: 'A skip bin to get rid of it?',
        hint: bins ? `About ${oldM2}m² of old wall, roughly ${bins.volume}m³ once it\u2019s broken up.` : '',
        kind: 'choice',
        options: [
          { value: true,
            label: bins ? `Yes, ${bins.count > 1 ? `${bins.count} × ` : ''}${bins.bin.m3}m³ bin` : 'Yes',
            sub: bins && bins.bin.price > 0 ? `$${money(Math.round(bins.bin.price * 100) * bins.count)} + GST` : 'Its own line on the quote',
            node: <BinGlyph /> },
          { value: false, label: 'No', sub: 'It goes another way', node: <WallGlyph none /> },
        ],
      },
      {
        id: 'sculpt',
        question: 'Land sculpting?',
        hint: rateHint(spec.sculpting, 'square metre', 'land sculpting'),
        kind: 'choice',
        options: [
          { value: true, label: 'Yes', sub: 'Shape the ground round the wall', node: <GroundGlyph shaped /> },
          { value: false, label: 'No', sub: 'Leave the ground as it is', node: <WallGlyph none /> },
        ],
      },
      {
        id: 'sculptM2',
        when: a => a.sculpt === true,
        question: 'How much ground to sculpt?',
        hint: 'In square metres.',
        kind: 'custom',
        render: ({ value, set }) => <NumberAsk value={value} set={set} unit="m²" label="Sculpting area" step="1" />,
      },
      {
        id: 'lawn',
        question: 'Sowing new lawn seed?',
        hint: rateHint(spec.lawn, 'square metre', 'lawn'),
        kind: 'choice',
        options: [
          { value: true, label: 'Yes', sub: 'New lawn when it\u2019s done', node: <GroundGlyph lawn /> },
          { value: false, label: 'No', sub: 'No lawn', node: <WallGlyph none /> },
        ],
      },
      {
        id: 'lawnM2',
        when: a => a.lawn === true,
        question: 'How much lawn?',
        hint: 'In square metres.',
        kind: 'custom',
        render: ({ value, set }) => <NumberAsk value={value} set={set} unit="m²" label="Lawn area" step="1" />,
      },
    ];
  }, [spec, answers.oldWall, lengthM, heightMm, faceM2]);

  const done = useMemo(() => {
    const shown = visibleSteps(steps, answers);
    return reachedThrough(shown, answers) >= shown.length;
  }, [steps, answers]);

  // The wall as far as it's answered: the drawing shows from length and height.
  const shown = useMemo(() => (lengthM > 0 && heightMm > 0
    ? wallTakeOff({ lengthM, heightMm, surcharge: answers.surcharge || 'none', spec, products, postKey: answers.post?.post || null })
    : null), [lengthM, heightMm, answers.surcharge, answers.post, spec, products]);
  const shownPrice = useMemo(() => (shown ? priceWall({ take: shown, products }) : null), [shown, products]);
  const take = done ? shown : null;
  const priced = take ? shownPrice : null;
  const name = take ? `Retaining wall, ${take.lengthM}m × ${take.heightMm}mm, ${take.post.label}s` : 'Retaining wall';

  useEffect(() => { onQuantityChange?.(take ? take.lengthM : 0); }, [take, onQuantityChange]);

  const extras = useMemo(() => {
    if (!take) return [];
    const out = [];
    if (answers.demolish && answers.oldWall?.m2) {
      const m2 = answers.oldWall.m2;
      out.push({ ...wallDemolishLine({ m2, spec, products }), key: 'demolish', name: `Demolish the existing retaining wall — ${m2}m²` });
      if (answers.dispose) {
        const b = wallDisposalLine({ m2, spec, products });
        if (b) out.push({ ...b, key: 'dispose', name: `Disposal — ${b.count > 1 ? `${b.count} × ` : ''}${b.name}` });
      }
    }
    if (answers.paint) {
      const p = wallPaintLine({ m2: take.faceM2, spec, products });
      if (p) out.push({ ...p, key: 'paint', name: `Painting or staining — ${take.faceM2}m²` });
    }
    if (answers.sculpt && Number(answers.sculptM2) > 0) {
      const s = wallSculptLine({ m2: Number(answers.sculptM2), spec, products });
      if (s) out.push({ ...s, key: 'sculpt', name: `Land sculpting — ${answers.sculptM2}m²` });
    }
    if (answers.lawn && Number(answers.lawnM2) > 0) {
      const l = wallLawnLine({ m2: Number(answers.lawnM2), spec, products });
      if (l) out.push({ ...l, key: 'lawn', name: `New lawn seed — ${answers.lawnM2}m²` });
    }
    return out;
  }, [take, spec, products, answers.demolish, answers.oldWall, answers.dispose, answers.paint, answers.sculpt, answers.sculptM2, answers.lawn, answers.lawnM2]);
  const pricedExtras = extras.filter(x => !x.unpriced);
  const unpricedExtras = extras.filter(x => x.unpriced);

  const labour = priced ? priced.labour : [];
  const total = priced ? { ...priced, labour } : null;
  const grand = total ? total.incGst + pricedExtras.reduce((t, x) => t + Math.round(x.exGst * 1.15), 0) : null;

  const svgFor = t => wallDrawingSvg(t, { logo, title: `Retaining wall, ${t.lengthM}m × ${t.heightMm}mm`, company: 'Dekker Group' });
  const sideSvg = useMemo(() => (shown ? wallDrawingSvg(shown, { title: `Retaining wall, ${shown.lengthM}m × ${shown.heightMm}mm` }) : null), [shown]);

  function startAgain() {
    setAnswers({});
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function raiseQuote(asQuote, another = false) {
    if (!take || !priced || !jobId) return;
    setBusy(another ? 'another' : asQuote ? 'quote' : 'proposal'); setErr('');
    const drawing = await deckSvgToPng(svgFor(take)).catch(() => null);
    const worded = combineWording([
      { wording: wallWording({ take, priced }) },
      ...pricedExtras.map(x => ({ wording: x.wording })),
    ]);
    const opts = {
      jobId, name, lines: priced.lines, labour, drawing,
      mediaProductId: wallLineProduct({ priced, spec, products })?.id || null, quoteWording: worded[0],
    };
    const more = pricedExtras.map((x, n) => ({
      jobId, name: x.name, lines: x.lines || [], labour: x.labour || [], quoteWording: worded[1 + n], mediaProductId: x.mediaProductId || null,
    }));
    try {
      if (!asQuote) {
        await quoteFromBom(api, { ...opts, asQuote: false });
        for (const o of more) await quoteFromBom(api, { ...o, asQuote: false });
        setMade({ kind: 'proposal', name });
        setBusy('');
        return;
      }
      let went = await addToQuote(api, quoteFromBom, opts,
        { targetRef: quoteTarget, ctx: quoteCtx, another: another || more.length > 0 });
      for (let n = 0; n < more.length; n++) {
        went = await addToQuote(api, quoteFromBom, more[n],
          { targetRef: quoteTarget, ctx: quoteCtx, another: another || n < more.length - 1 });
      }
      if (went === 'navigated') return;
      if (another) startAgain();
      setMade({ kind: 'added', name, another });
      setBusy('');
    } catch (e) {
      setErr(e.response?.data?.error || (asQuote ? 'Could not add this to a quote' : 'Could not save this as a proposal'));
      setBusy('');
    }
  }

  const readBack = take ? [
    { label: 'Wall', value: `${take.lengthM}m long, ${take.heightMm}mm high (${take.faceM2}m² of face)` },
    { label: 'Above it', value: SURCHARGES.find(s => s.key === take.surcharge)?.label || 'Nothing' },
    { label: 'Posts', value: `${take.posts.count} × ${take.post.label}, ${(take.posts.lengthMm / 1000).toFixed(1)}m long, at ${take.posts.spacingMm}mm centres, ${take.posts.embedMm}mm in the ground` },
    { label: 'Rails', value: `${take.rails.courses} rows, ${take.rails.metres}m: ${take.rails.cut.byLength.map(l => `${l.count} × ${(l.mm / 1000).toFixed(1)}m`).join(' + ')}` },
    { label: 'Screws', value: `${take.screws} (${spec.rules.screwsPerRailPerPost} per rail at each post)` },
    { label: 'Concrete', value: `${take.concreteBags} bags` },
    { label: 'Drainage', value: `${take.drainage.clothM2}m² filter cloth, ${take.drainage.drainM}m coil drain, ${take.drainage.metalM3}m³ drainage metal, ${take.drainage.topsoilM3}m³ topsoil` },
    ...extras.map(x => ({
      label: { demolish: 'Demolition', dispose: 'Disposal', paint: 'Painting', sculpt: 'Sculpting', lawn: 'Lawn' }[x.key],
      value: x.unpriced
        ? `${x.name}: no rate or product set in Presenter Setup, so it is left off the quote`
        : `${x.name}: $${money(Math.round(x.exGst * 1.15))} incl. GST, its own line`,
    })),
  ] : [];
  const toOrder = priced ? wallOrder(priced) : [];

  if (loading) return <div className={wiz.loading}>Loading the price list…</div>;
  const priceBar = shownPrice && shownPrice.incGst > 0;

  return (
    <div className={wiz.page}>
      {priceBar && (
        <div className={wiz.livePrice} aria-live="polite" data-testid="live-price">
          <span className={wiz.liveLabel}>{done ? 'Total' : 'So far'}</span>
          <strong>${money(done && grand != null ? grand : shownPrice.incGst)}</strong>
          <span className={wiz.liveSub}>
            incl. GST · {shown.lengthM}m of wall{done ? (pricedExtras.length ? ` and ${pricedExtras.length} extra${pricedExtras.length === 1 ? '' : 's'}` : '') : '; updates as you pick'}
          </span>
        </div>
      )}
      <div style={{ '--aside-top': priceBar ? '56px' : '0px', height: '100%' }}>
        <StepFlow steps={steps} answers={answers} onAnswer={setAnswer}
          aside={sideSvg && (
            <section aria-label="Technical drawing">
              <div className={wiz.asideHead}>
                <div>
                  <h3 style={{ margin: '0 0 2px', fontSize: 15 }}>Your retaining wall</h3>
                  <p style={{ margin: '0 0 8px', color: '#64748b', fontSize: 12 }}>
                    {shown.lengthM}m × {shown.heightMm}mm · {shown.posts.count} {shown.post.short} posts · {shown.rails.courses} rows of rails
                  </p>
                </div>
                <button type="button" className={wiz.ghost} onClick={() => setSheet(svgFor(shown))}>Technical drawing</button>
              </div>
              <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(sideSvg)}`}
                alt="Retaining wall drawing" data-testid="side-drawing" className={wiz.sideImg} />
              {shown.warnings.map(w => <p key={w} className={css.warn} role="note">{w}</p>)}
              <p className={wiz.asideFoot}>Drawn from what&rsquo;s picked. The drawing goes on the quote with the wall.</p>
            </section>
          )}>
          {consent && !take && (
            <p className={css.warn} role="note" data-testid="consent-warning">{CONSENT_WARNING}</p>
          )}
          <CalcResult
            total={total} labour={labour} readBack={readBack} name={name} warnings={take?.warnings || []}
            jobId={jobId} busy={busy} err={err} made={made}
            onQuote={() => raiseQuote(true)} onProposal={() => raiseQuote(false)}
            onAnother={() => raiseQuote(true, true)}
            intoQuote={!!(quoteCtx.quoteId || quoteTarget.current)}
            onPickAll={onPick && (() => {
              for (const l of priced.lines) if (l.product && l.qty > 0) onPick({ ...l.product, quantity: l.qty });
            })}
          />
          {toOrder.length > 0 && (
            <div className={css.order} data-testid="wall-order">
              <strong>To order</strong>
              <span>The job is costed for what it uses. Whole lengths, boxes and coils are bought, and what&rsquo;s left over can go to another job.</span>
              <ul>
                {toOrder.map(o => (
                  <li key={o.key}>
                    {o.name}: order {o.order} {one(o.unit, o.order)}, uses {o.key === 'screws' && o.unit === 'boxes' ? `${o.used} screws` : o.used},{' '}
                    {o.key === 'screws' && o.unit === 'boxes' ? `${o.leftover} screw${o.leftover === 1 ? '' : 's'}` : `${o.leftover} ${one(o.unit, o.leftover)}`} left over
                  </li>
                ))}
              </ul>
            </div>
          )}
          {take && (pricedExtras.length > 0 || unpricedExtras.length > 0 || priced.noLabour) && (
            <p className={css.hint}>
              {pricedExtras.length > 0 && <>{pricedExtras.map(x => x.name).join(', ')} {pricedExtras.length === 1 ? 'goes' : 'go'} on as {pricedExtras.length === 1 ? 'its own line' : 'their own lines'}. </>}
              {unpricedExtras.length > 0 && <><strong>Not added:</strong> {unpricedExtras.map(x => x.name).join(', ')}: set the rate or pick a product in Presenter Setup › Retaining Wall Calculator. </>}
              {priced.noLabour && <>No labour rates are set for retaining walls yet (Presenter Setup › Retaining Wall Calculator).</>}
            </p>
          )}
        </StepFlow>
      </div>

      {sheet && (
        <div className={css.sheetOverlay} role="dialog" aria-label="Technical drawing sheet" onClick={() => setSheet(null)}>
          <div className={css.sheet} onClick={e => e.stopPropagation()}>
            <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(sheet)}`} alt="Retaining wall technical drawing" />
            <div className={css.sheetBar}>
              <a href={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(sheet)}`} download={`${name}.svg`}>Download</a>
              <button type="button" onClick={() => setSheet(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function NumberAsk({ value, set, unit, label, step = '1', whole = false, warn }) {
  const [v, setV] = useState(value ?? '');
  const n = Number(v);
  const ok = n > 0;
  const note = ok && warn ? warn(n) : '';
  return (
    <div className={wiz.runsBlock}>
      <div className={wiz.typed}>
        <label className={wiz.typedRow}>
          <span>{label.replace(/^Wall /, '').replace(/^./, c => c.toUpperCase())}</span>
          <input type="number" inputMode={whole ? 'numeric' : 'decimal'} min="0" step={step} aria-label={label}
            value={v} onChange={e => setV(e.target.value)} />
          <em>{unit}</em>
        </label>
      </div>
      {note && <p className={css.warn} role="note">{note}</p>}
      <div className={wiz.runActions}>
        <button type="button" className={wiz.go} disabled={!ok}
          onClick={() => set(whole ? Math.round(n) : r2(n))}>{ok ? `Next · ${whole ? Math.round(n) : r2(n)}${unit === 'm' || unit === 'mm' ? unit : ` ${unit}`}` : 'Next'}</button>
      </div>
    </div>
  );
}

function PostAsk({ value, set, spec, lengthM, heightMm }) {
  const [post, setPost] = useState(value?.post || null);
  if (!(lengthM > 0) || !(heightMm > 0)) return <div className={wiz.runsBlock}><p style={{ color: '#64748b' }}>Answer the length and height first.</p></div>;
  const auto = postFor(spec, heightMm);
  const pick = spec.posts.find(p => p.key === post) || auto;
  const take = wallTakeOff({ lengthM, heightMm, spec, postKey: pick.key });
  const row = { display: 'flex', gap: 10, alignItems: 'baseline', padding: '6px 0', borderBottom: '1px solid #e2e8f0', fontSize: 15 };
  return (
    <div className={wiz.runsBlock} data-testid="post-check">
      <div style={row}><strong style={{ minWidth: 80 }}>Posts</strong>
        <span>{take.posts.count} × {pick.label}, {(take.posts.lengthMm / 1000).toFixed(1)}m long ({take.posts.embedMm}mm in the ground), at {take.posts.spacingMm}mm centres
          {pick.key === auto.key && <em style={{ color: '#64748b' }}> · walls up to {auto.upToMm}mm</em>}</span></div>
      <div style={row}><strong style={{ minWidth: 80 }}>Rails</strong>
        <span>{take.rails.courses} rows of {spec.rail.label.replace(/ rail$/, '')} behind the posts, {take.rails.metres}m: {take.rails.cut.byLength.map(l => `${l.count} × ${(l.mm / 1000).toFixed(1)}m`).join(' + ')}</span></div>
      <div role="radiogroup" aria-label="Post" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        {spec.posts.map(p => {
          const l = postLengthFor({ post: p, heightMm, rules: spec.rules });
          return (
            <button key={p.key} type="button" role="radio" aria-checked={pick.key === p.key}
              onClick={() => setPost(p.key === auto.key ? null : p.key)}
              style={{
                border: pick.key === p.key ? '2px solid #1d4ed8' : '1px solid #cbd5e1', background: pick.key === p.key ? '#eff6ff' : '#fff',
                borderRadius: 8, padding: '6px 10px', cursor: 'pointer', textAlign: 'left',
              }}>
              <strong style={{ display: 'block' }}>{p.label}{p.key === auto.key ? ' (picked)' : ''}</strong>
              <span style={{ fontSize: 12, color: '#64748b' }}>{l.tooShort ? 'No length long enough' : `${(l.lengthMm / 1000).toFixed(1)}m at ${p.spacingMm}mm`}</span>
            </button>
          );
        })}
      </div>
      <div className={wiz.runActions}>
        <button type="button" className={wiz.go} onClick={() => set({ post })}>Next</button>
      </div>
    </div>
  );
}

function OldWallSize({ value, set, startL, startH }) {
  const [len, setLen] = useState(value?.length ?? (startL || ''));
  const [ht, setHt] = useState(value?.height ?? (startH ? startH / 1000 : ''));
  const m2 = r2(Number(len) * Number(ht));
  const ok = m2 > 0;
  return (
    <div className={wiz.runsBlock}>
      <div className={wiz.typed}>
        <label className={wiz.typedRow}>
          <span>Length</span>
          <input type="number" inputMode="decimal" min="0" step="0.1" aria-label="Old wall length" value={len} onChange={e => setLen(e.target.value)} />
          <em>m</em>
        </label>
        <label className={wiz.typedRow}>
          <span>Height</span>
          <input type="number" inputMode="decimal" min="0" step="0.1" aria-label="Old wall height" value={ht} onChange={e => setHt(e.target.value)} />
          <em>m</em>
        </label>
      </div>
      <div className={wiz.runActions}>
        <button type="button" className={wiz.go} disabled={!ok}
          onClick={() => set({ length: Number(len), height: Number(ht), m2 })}>{ok ? `Next · ${m2}m²` : 'Next'}</button>
      </div>
    </div>
  );
}

function WallGlyph({ above = null, stained = false, old = false, none = false }) {
  const rail = stained ? '#7c3f1d' : '#c8a27a';
  return (
    <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
      <rect x="6" y="6" width="108" height="84" rx="6" fill="#fff" stroke="#e2e8f0" strokeWidth="2" />
      {none ? (
        <rect x="18" y="18" width="84" height="62" fill="none" stroke="#cbd5e1" strokeWidth="2" strokeDasharray="5 4" />
      ) : (
        <>
          <path d="M14 78 L106 78" stroke="#a16207" strokeWidth="2.5" />
          <path d={above === 'slope' ? 'M54 42 L106 20 L106 78 L54 78 Z' : 'M54 42 L106 42 L106 78 L54 78 Z'} fill="#e7d3b0" />
          {old ? (
            <g stroke="#78350f" strokeWidth="5" strokeLinecap="round"><path d="M30 76 L44 44 M46 76 L54 48" /></g>
          ) : (
            <>
              {[0, 1, 2].map(i => <rect key={i} x="44" y={46 + i * 10.5} width="10" height="9.5" fill={rail} stroke="#8b5e34" strokeWidth="0.8" />)}
              {[0].map(i => <rect key={i} x="36" y="42" width="8" height="36" fill="#8b5e34" />)}
            </>
          )}
          {above === 'driveway' && <g><rect x="66" y="30" width="30" height="10" rx="3" fill="#475569" /><circle cx="72" cy="41" r="3" fill="#111827" /><circle cx="90" cy="41" r="3" fill="#111827" /></g>}
          {above === 'building' && <path d="M66 42 L66 24 L80 14 L94 24 L94 42 Z" fill="#94a3b8" stroke="#475569" strokeWidth="1.5" />}
          {above === 'none' && <path d="M64 42 q4 -8 8 0 M80 42 q4 -8 8 0" stroke="#16a34a" strokeWidth="2.5" fill="none" />}
        </>
      )}
    </svg>
  );
}

function GroundGlyph({ shaped = false, lawn = false }) {
  return (
    <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
      <rect x="6" y="6" width="108" height="84" rx="6" fill="#fff" stroke="#e2e8f0" strokeWidth="2" />
      <path d={shaped ? 'M12 70 Q40 40 60 56 T108 46 L108 82 L12 82 Z' : 'M12 60 L108 60 L108 82 L12 82 Z'} fill={lawn ? '#86efac' : '#e7d3b0'} />
      {lawn && <path d="M20 60 l2 -6 l2 6 M40 60 l2 -6 l2 6 M60 60 l2 -6 l2 6 M80 60 l2 -6 l2 6 M98 60 l2 -6 l2 6" stroke="#15803d" strokeWidth="2" fill="none" />}
    </svg>
  );
}

function BinGlyph() {
  return (
    <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
      <rect x="6" y="6" width="108" height="84" rx="6" fill="#fff" stroke="#e2e8f0" strokeWidth="2" />
      <path d="M20 34 L100 34 L90 76 L30 76 Z" fill="#f59e0b" stroke="#b45309" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M38 34 L44 22 M60 34 L58 18 M80 34 L76 24" stroke="#78350f" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}
