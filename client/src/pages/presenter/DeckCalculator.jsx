import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import api from '../../lib/api';
import RunPlanner from '../../components/plan/RunPlanner';
import StepFlow, { visibleSteps, reachedThrough } from '../../components/calc/StepFlow';
import CalcResult from '../../components/calc/CalcResult';
import ProductImage from '../../components/products/ProductImage';
import { quoteFromBom } from '../../components/calc/bomToQuote';
import { shapesOf, activeIdOf } from '../../components/plan/planShapes';
import { planToDataUrl } from '../../components/plan/planSvg';
import { usePresenterQuote, addToQuote } from './presenterQuote';
import { combineWording } from './palingFence';
import { MeasureGlyph } from './palingArt';
import { COLOURS, areaOfPoly } from './deckPlan';
import {
  readDeckSpec, deckTakeOff, priceDeck, deckWording, ekodeckProducts,
  demolishDeckLine, deckBins, deckDisposalLine, deckPaintLine,
  DECK_GROUPS, pictureFor, deckOrder, deckLineProduct,
} from './deckBuild';
import { deckDrawingSvg, deckPlanSvg, deckSvgToPng, DECK_VIEWS } from './deckDrawing';
import { loadDeckingPictures } from './deckPictures';
import wiz from './PalingFenceWizard.module.css';
import css from './DeckCalculator.module.css';

// The whole deck (Kyle, 29/12/2026), asked one question at a time down the
// page like the fence calculator, so it reads as well in front of a customer
// as it does for us, and can go on the website the way Build Your Fence did.
//
// The deck is measured (typed, drawn, or a drawing already on the job), the
// decking picked (any kind set up, not only Ekodeck), and its height asked;
// the joists, bearers and piles are worked out under it. The drawing beside
// the questions switches between decking and joists, and bearers and piles,
// and the full technical drawing goes on the quote with the price. Taking an
// old deck out, a skip bin for it, and staining a timber deck are each their
// own line, like the fence's.
//
// How we build (spans, spacings, sizes, rates, which product is which) is in
// Presenter Setup › Deck Calculator, not in here.
//
// Kyle, 30/12/2026: the decking is asked as composite, pine or hardwood
// first, then which one, with the Sales Presenter's own decking pictures on
// the answers. The drawing has three views (decking, joists, bearers and
// piles), and all three go on the quote. The joists and bearers question is
// a check: the calculator picks, the screen says what and why, and Next.

const money = cents => (cents / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = v => Math.round(v * 100) / 100;
const one = (unit, n) => (n === 1 ? ({ lengths: 'length', boxes: 'box', kits: 'kit', screws: 'screw' }[unit] || unit) : unit);

// The questions whose options are tried on the drawing before being picked.
const DRAWN_STEPS = new Set(['group', 'board', 'colour', 'design', 'direction']);

export default function DeckCalculator({ jobId = null, onPick, onQuantityChange }) {
  const [spec, setSpec] = useState(() => readDeckSpec(null));
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [logo, setLogo] = useState(null);
  const [answers, setAnswers] = useState({});
  const [trying, setTrying] = useState(null);
  const [drawing, setDrawing] = useState(false);
  const [view, setView] = useState('boards');
  const [pictures, setPictures] = useState([]);
  const [sheet, setSheet] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [made, setMade] = useState(null);
  const quoteCtx = usePresenterQuote();
  const quoteTarget = useRef(null);

  useEffect(() => {
    Promise.all([
      api.get('/settings/deck').then(r => r.data).catch(() => ({})),
      api.get('/products').then(r => r.data).catch(() => []),
    ]).then(([stored, list]) => { setSpec(readDeckSpec(stored)); setProducts(list); })
      .finally(() => setLoading(false));
    api.get('/settings/themes').then(r => {
      const list = (r.data || []).filter(t => !t.archived);
      const t = list.find(x => x.isDefault) || list[0];
      if (t?.logoBase64) setLogo(t.logoBase64);
    }).catch(() => {});
    loadDeckingPictures(api).then(setPictures);
  }, []);

  const setAnswer = useCallback((id, value) => {
    setMade(null);
    setAnswers(a => {
      const next = { ...a, [id]: value };
      if (id === 'measure' && a.measure !== value) delete next.shape;
      // A group with one decking in it has nothing more to ask.
      if (id === 'group' && a.group !== value) {
        const inGroup = spec.boards.filter(b => b.group === value);
        delete next.colour; delete next.paint; delete next.frame;
        if (inGroup.length === 1) next.board = inGroup[0].key; else delete next.board;
      }
      if (id === 'board' && a.board !== value) { delete next.colour; delete next.paint; delete next.frame; }
      if (id === 'height') delete next.frame;
      if (id === 'demolish' && !value) { delete next.oldDeck; delete next.dispose; }
      if (id === 'oldDeck') delete next.dispose;
      return next;
    });
  }, [spec]);

  const boardOf = useCallback(key => spec.boards.find(b => b.key === key), [spec]);
  const groups = useMemo(() => DECK_GROUPS.filter(g => spec.boards.some(b => b.group === g.key)), [spec]);
  // A picture for a decking or a group: the Sales Presenter's, or none.
  const picOf = useCallback(item => {
    const own = pictureFor(item, pictures);
    if (own || !item.label || !DECK_GROUPS.includes(item)) return own;
    // A group with no picture of its own borrows its first decking's.
    for (const b of spec.boards.filter(x => x.group === item.key)) {
      const p = pictureFor(b, pictures);
      if (p) return p;
    }
    return null;
  }, [pictures, spec]);
  const shape = answers.shape || null;
  const areaM2 = shape ? r2(areaOfPoly(shape.points)) : 0;

  // The deck as answered so far, with the calculator's own bearer: what the
  // joists and bearers check shows.
  const frameTake = useMemo(() => {
    if (!answers.shape || !answers.board || !answers.height) return null;
    const h = answers.height;
    return deckTakeOff({
      points: answers.shape.points, closed: true, spec, boardKey: answers.board, products,
      design: answers.design || 'plain', boardsAcross: (answers.direction || 'across') === 'across',
      heightNearMm: Number(h.near) || 450, heightFarMm: h.far ? Number(h.far) : null,
    });
  }, [answers.shape, answers.board, answers.height, answers.design, answers.direction, spec, products]);

  // ── The questions ─────────────────────────────────────────────────────────
  const steps = useMemo(() => {
    const oldM2 = Number(answers.oldDeck) || 0;
    const bins = oldM2 ? deckBins({ m2: oldM2, spec }) : null;
    return [
      {
        id: 'measure',
        question: 'Enter the size, draw it, or use an existing drawing?',
        hint: 'Drawing it keeps the shape, for an L-shaped or angled deck.',
        kind: 'choice',
        options: [
          { value: 'type', label: 'Enter the size', sub: 'Length and width, in metres', node: <MeasureGlyph kind="type" /> },
          { value: 'draw', label: 'Draw the deck', sub: 'Any shape, edge by edge', node: <MeasureGlyph kind="draw" /> },
          ...(jobId ? [{ value: 'existing', label: 'Use an existing drawing',
            sub: 'A deck drawn in the job\u2019s drawing tool', node: <MeasureGlyph kind="existing" /> }] : []),
        ],
      },
      {
        id: 'shape',
        question: answers.measure === 'draw' ? 'Draw the deck'
          : answers.measure === 'existing' ? 'Which drawing?' : 'How big is the deck?',
        hint: answers.measure === 'draw'
          ? 'Drag out each edge and finish on the corner you started at. Type over any measurement to make it exact.'
          : answers.measure === 'existing'
            ? 'The drawings saved on this job with a closed outline in them.'
            : 'The outside size of the decking.',
        kind: 'custom',
        render: ({ value, set }) => (answers.measure === 'draw'
          ? <DrawnShape value={value} onOpen={() => setDrawing(true)} />
          : answers.measure === 'existing'
            ? <ExistingDeck jobId={jobId} value={value} onUse={set} />
            : <TypedSize value={value} set={set} />),
      },
      {
        id: 'group',
        question: 'Which decking?',
        hint: 'Tap one to see it on the drawing.',
        kind: 'choice',
        options: groups.map(g => {
          const pic = picOf(g);
          const glyph = <BoardGlyph board={{ kind: g.key === 'composite' ? 'ekodeck' : 'timber', hard: g.key === 'hardwood' }} />;
          // No picture of its own: its first decking's photo or product picture.
          const first = spec.boards.find(b => b.group === g.key && (b.mediaProductId || b.productId));
          return {
            value: g.key, label: g.label, sub: g.sub,
            node: pic ? <img src={pic} alt="" loading="lazy" className={css.swatch} />
              : first ? <DeckingPicture board={first} fallback={glyph} /> : glyph,
          };
        }),
      },
      {
        id: 'board',
        when: a => spec.boards.filter(b => b.group === a.group).length > 1,
        question: `Which ${(DECK_GROUPS.find(g => g.key === answers.group)?.label || 'decking').toLowerCase()}?`,
        hint: 'The boards, their screws and the joist spacing follow the decking: 600mm centres under 32mm thick boards, 450mm under thinner.',
        kind: 'choice',
        options: spec.boards.filter(b => b.group === answers.group).map(b => {
          // Its own deck photo, else its product's picture (Kyle, 2/1/2027),
          // else the Sales Presenter's, else a drawn one.
          const pic = picOf(b);
          const after = pic ? <img src={pic} alt="" loading="lazy" className={css.swatch} /> : <BoardGlyph board={b} />;
          return {
            value: b.key, label: b.label, sub: b.sub || `${b.widthMm} x ${b.thicknessMm}`,
            node: <DeckingPicture board={b} fallback={after} />,
          };
        }),
      },
      {
        id: 'colour',
        when: a => boardOf(a.board)?.kind === 'ekodeck',
        question: 'Which colour?',
        hint: 'Ekodeck Designer Series. Named on the quote.',
        kind: 'choice',
        options: COLOURS.map(c => ({
          value: c.key, label: c.name, sub: 'Ekodeck',
          node: <img src={`/ekodeck/${c.key}.jpg`} alt="" loading="lazy" className={css.swatch} />,
        })),
      },
      {
        id: 'design',
        question: 'Plain, or a picture frame?',
        hint: 'A picture frame runs a board round the edge, with the rest butting into it.',
        kind: 'choice',
        options: [
          { value: 'plain', label: 'Plain', sub: 'Boards wall to wall', node: <LayoutGlyph frame={false} /> },
          { value: 'frame', label: 'Picture frame', sub: 'A board round the edge', node: <LayoutGlyph frame /> },
        ],
      },
      {
        id: 'direction',
        question: 'Which way do the boards run?',
        hint: 'As the deck is drawn. The joists run the other way.',
        kind: 'choice',
        options: [
          { value: 'across', label: 'Across', sub: 'Left to right', node: <LayoutGlyph across /> },
          { value: 'along', label: 'Up and down', sub: 'Top to bottom', node: <LayoutGlyph across={false} /> },
        ],
      },
      {
        id: 'height',
        question: 'How high is the deck?',
        hint: 'To the top of the decking, from the ground. If the ground falls away, give the height at the far edge too.',
        kind: 'custom',
        render: ({ value, set }) => <HeightAsk value={value} set={set} />,
      },
      {
        id: 'frame',
        question: 'Joists and bearers',
        hint: 'Worked out from the decking and the height. Check it and carry on, or pick another bearer.',
        kind: 'custom',
        render: ({ value, set }) => <FrameAsk value={value} set={set} take={frameTake} />,
      },
      {
        id: 'paint',
        when: a => !!a.board && boardOf(a.board)?.kind !== 'ekodeck',
        question: 'Staining or oiling?',
        hint: spec.painting.perM2 > 0
          ? `$${money(Math.round(spec.painting.perM2 * 100))} a square metre of decking, its own line on the quote.`
          : 'Its own line on the quote. Set the rate per square metre in Presenter Setup.',
        kind: 'choice',
        options: [
          { value: false, label: 'No', sub: 'Left to weather', node: <BoardGlyph board={{ kind: 'timber' }} /> },
          { value: true, label: 'Yes', sub: areaM2 ? `${areaM2}m² of decking` : 'The decking surface', node: <BoardGlyph board={{ kind: 'timber' }} stained /> },
        ],
      },
      {
        id: 'demolish',
        question: 'Demolishing an existing deck?',
        hint: 'Taking the old one out is its own line on the quote, by the square metre.',
        kind: 'choice',
        options: [
          { value: true, label: 'Yes', sub: 'An old deck comes out first', node: <LayoutGlyph old /> },
          { value: false, label: 'No', sub: 'Nothing to take out', node: <LayoutGlyph none /> },
        ],
      },
      {
        id: 'oldDeck',
        when: a => a.demolish === true,
        question: 'How big is the old deck?',
        hint: 'Its area in square metres. It starts at the new deck\u2019s size.',
        kind: 'custom',
        render: ({ value, set }) => <OldDeckSize value={value} set={set} startM2={areaM2} />,
      },
      {
        id: 'dispose',
        when: a => a.demolish === true,
        question: 'A skip bin to get rid of it?',
        hint: bins ? `About ${oldM2}m² of old deck, roughly ${bins.volume}m³ once it\u2019s broken up.` : '',
        kind: 'choice',
        options: [
          { value: true,
            label: bins ? `Yes, ${bins.count > 1 ? `${bins.count} × ` : ''}${bins.bin.m3}m³ bin` : 'Yes',
            sub: bins && bins.bin.price > 0 ? `$${money(Math.round(bins.bin.price * 100) * bins.count)} + GST` : 'Its own line on the quote',
            node: <BinGlyph /> },
          { value: false, label: 'No', sub: 'It goes another way', node: <LayoutGlyph none /> },
        ],
      },
    ];
  }, [spec, boardOf, jobId, answers.measure, answers.oldDeck, answers.group, areaM2, groups, picOf, frameTake]);

  const done = useMemo(() => {
    const shown = visibleSteps(steps, answers);
    return reachedThrough(shown, answers) >= shown.length;
  }, [steps, answers]);

  // ── The take-off ──────────────────────────────────────────────────────────
  // What is being looked at: the answers, with an option being tried on in
  // place of its answer, and the plainest choice for anything not picked yet.
  const look = useMemo(() => (trying ? { ...answers, [trying.id]: trying.value } : answers), [answers, trying]);
  const shown = useMemo(() => {
    if (!look.shape) return null;
    // The decking being looked at: the one picked, unless a group is being
    // tried (or picked and not narrowed yet), then that group's first.
    const picked = boardOf(look.board);
    const b = (look.group && picked?.group !== look.group ? spec.boards.find(x => x.group === look.group) : picked)
      || spec.boards[0];
    const h = look.height || {};
    return deckTakeOff({
      points: look.shape.points, closed: true, spec, boardKey: b?.key, products,
      design: look.design || 'plain', boardsAcross: (look.direction || 'across') === 'across',
      heightNearMm: Number(h.near) || 450, heightFarMm: h.far ? Number(h.far) : null,
      bearerKey: look.frame?.bearer || null,
    });
  }, [look, spec, boardOf, products]);
  const lookColour = look.colour || COLOURS[2].key;
  const shownPrice = useMemo(() => (shown ? priceDeck({ take: shown, spec, products, colourKey: lookColour }) : null),
    [shown, spec, products, lookColour]);
  const take = done && !trying ? shown : null;
  const priced = take ? shownPrice : null;

  const board = boardOf(answers.board);
  const eko = board?.kind === 'ekodeck' ? ekodeckProducts(products, answers.colour || COLOURS[2].key) : null;
  const name = take ? `Deck, ${take.areaM2}m², ${eko ? `Ekodeck ${eko.colour.name}` : board?.label || 'decking'}` : 'Deck';

  useEffect(() => { onQuantityChange?.(take ? take.areaM2 : 0); }, [take, onQuantityChange]);

  const extras = useMemo(() => {
    if (!take) return [];
    const out = [];
    const oldM2 = answers.demolish ? Number(answers.oldDeck) || 0 : 0;
    if (oldM2) {
      const d = demolishDeckLine({ m2: oldM2, spec, products });
      out.push({ ...d, key: 'demolish', name: `Demolish the existing deck — ${oldM2}m²` });
      if (answers.dispose) {
        const b = deckDisposalLine({ m2: oldM2, spec, products });
        if (b) out.push({ ...b, key: 'dispose', name: `Disposal — ${b.count > 1 ? `${b.count} × ` : ''}${b.name}` });
      }
    }
    if (answers.paint) {
      const p = deckPaintLine({ m2: take.areaM2, spec, products });
      if (p) out.push({ ...p, key: 'paint', name: `Staining or oiling — ${p.m2}m²` });
    }
    return out;
  }, [take, spec, products, answers.demolish, answers.oldDeck, answers.dispose, answers.paint]);
  const pricedExtras = extras.filter(x => !x.unpriced);
  const unpricedExtras = extras.filter(x => x.unpriced);

  const labour = priced ? priced.labour.filter(l => l.charge > 0 && l.quantity > 0) : [];
  const total = priced ? { ...priced, labour } : null;
  const grand = total ? total.incGst + pricedExtras.reduce((t, x) => t + Math.round(x.exGst * 1.15), 0) : null;

  const svgFor = (t, v = 'boards') => deckDrawingSvg(t, { view: v, logo, title: name, company: 'Dekker Group' });
  const sideSvg = useMemo(() => (shown ? deckPlanSvg(shown, view) : null), [shown, view]);

  function startAgain() {
    setAnswers({}); setTrying(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function raiseQuote(asQuote, another = false) {
    if (!take || !priced || !jobId) return;
    setBusy(another ? 'another' : asQuote ? 'quote' : 'proposal'); setErr('');
    // All three views (Kyle, 30/12/2026): the decking is the line's drawing,
    // the joists and the bearers and piles follow it.
    const pngs = await Promise.all(DECK_VIEWS.map(v => deckSvgToPng(svgFor(take, v.key)).catch(() => null)));
    const drawingPng = pngs[0];
    const moreDrawings = DECK_VIEWS.slice(1).map((v, n) => ({ title: `${v.label} plan`, png: pngs[n + 1] })).filter(d => d.png);
    const worded = combineWording([
      { wording: deckWording({ take, priced, colourName: eko?.colour.name }) },
      ...pricedExtras.map(x => ({ wording: x.wording })),
    ]);
    // The decking's picture on the line (its deck photo, else the decking
    // product's), and the decking's brochure with it.
    const opts = {
      jobId, name, lines: priced.lines, labour, drawing: drawingPng, moreDrawings,
      mediaProductId: take.board?.mediaProductId || deckLineProduct(priced)?.id || null, quoteWording: worded[0],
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
    { label: 'Deck', value: `${take.areaM2}m², ${take.perimeterM}m round${shape?.label ? ` (${shape.label})` : ''}` },
    { label: 'Decking', value: `${eko ? `${board.label}, ${eko.colour.name}` : board.label}, ${answers.design === 'frame' ? 'picture frame' : 'plain'}` },
    { label: 'Height', value: take.heightNearMm === take.heightFarMm ? `${take.heightNearMm}mm` : `${take.heightNearMm} to ${take.heightFarMm}mm` },
    { label: 'Joists', value: `${take.joist.size} at ${take.joistSpacingMm}mm centres` },
    { label: 'Bearers', value: `${take.bearer.label}, ${take.bearers.count} lines ${take.bearers.spacingMm}mm apart` },
    { label: 'Piles', value: `${take.piles.count} ${take.pileLabel} at up to ${take.piles.spacingMm}mm${take.piles.braced ? `, ${take.piles.braced} braced` : ''}, ${take.concreteBags} bags of concrete` },
    { label: 'Timber', value: take.timberCut.map(c => `${c.size}: ${c.byLength.map(l => `${l.count} × ${(l.mm / 1000).toFixed(1)}m`).join(' + ')}`).join('; ') },
    ...(take.screws.total ? [{ label: 'Screws', value: `${take.screws.total.toLocaleString('en-NZ')} (${take.screws.perCrossing} a board at each joist${take.screws.frame ? `, ${take.screws.frame} for the frame` : ''})` }] : []),
    ...extras.map(x => ({
      label: { demolish: 'Demolition', dispose: 'Disposal', paint: 'Staining' }[x.key],
      value: x.unpriced
        ? `${x.name}: no rate set in Presenter Setup, so it is left off the quote`
        : `${x.name}: $${money(Math.round(x.exGst * 1.15))} incl. GST, its own line`,
    })),
  ] : [];

  const toOrder = priced ? deckOrder(priced) : [];

  if (loading) return <div className={wiz.loading}>Loading the price list…</div>;
  const priceBar = shownPrice && shownPrice.incGst > 0;

  return (
    <div className={wiz.page}>
      {priceBar && (
        <div className={wiz.livePrice} aria-live="polite" data-testid="live-price">
          <span className={wiz.liveLabel}>{done ? 'Total' : 'So far'}</span>
          <strong>${money(done && grand != null ? grand : shownPrice.incGst)}</strong>
          <span className={wiz.liveSub}>
            incl. GST · {shown.areaM2}m² of deck{done ? (pricedExtras.length ? ` and ${pricedExtras.length} extra${pricedExtras.length === 1 ? '' : 's'}` : '') : '; updates as you pick'}
          </span>
        </div>
      )}
      <div style={{ '--aside-top': priceBar ? '56px' : '0px', height: '100%' }}>
        <StepFlow steps={steps} answers={answers} onAnswer={setAnswer}
          preview={id => DRAWN_STEPS.has(id)}
          onPreview={(id, value) => setTrying(id == null ? null : { id, value })}
          aside={sideSvg && (
            <section aria-label="Deck drawing">
              <div className={wiz.asideHead}>
                <div>
                  <h3 style={{ margin: '0 0 2px', fontSize: 15 }}>{trying ? 'Trying this option' : 'Your deck'}</h3>
                  <p style={{ margin: '0 0 8px', color: '#64748b', fontSize: 12 }}>
                    {shown.areaM2}m² · {shown.joists.count} joists{shown.joists.frame ? ` + ${shown.joists.frame} frame` : ''} · {shown.bearers.count} bearers · {shown.piles.count} piles
                  </p>
                </div>
                <button type="button" className={wiz.ghost} onClick={() => setSheet(svgFor(shown, view))}>Technical drawing</button>
              </div>
              <div className={css.views} role="tablist" aria-label="Drawing view">
                {DECK_VIEWS.map(v => (
                  <button key={v.key} type="button" role="tab" aria-selected={view === v.key}
                    className={view === v.key ? css.viewOn : css.view} onClick={() => setView(v.key)}>{v.label}</button>
                ))}
              </div>
              <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(sideSvg)}`}
                alt={DECK_VIEWS.find(v => v.key === view)?.label} data-testid="side-drawing" className={wiz.sideImg} />
              {view === 'joists' && (
                <p className={css.legend}>
                  <span className={css.keyBearer} /> Joist {shown.joist.size} at {shown.joistSpacingMm} centres, with a boundary joist round the edge
                </p>
              )}
              {view === 'frame' && (
                <p className={css.legend}>
                  <span className={css.keyBearer} /> Bearer {shown.bearer.label}
                  <span className={css.keyPile} /> Pile
                  {shown.piles.braced > 0 && <><span className={css.keyBraced} /> Braced</>}
                </p>
              )}
              {shown.warnings.map(w => <p key={w} className={css.warn} role="note">{w}</p>)}
              <p className={wiz.asideFoot}>Drawn from what&rsquo;s picked. All three drawings go on the quote with the deck.</p>
            </section>
          )}>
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
            <div className={css.order} data-testid="deck-order">
              <strong>To order</strong>
              <span>The job is costed for what it uses, timber decking with its allowance for offcuts. Whole boxes and lengths are bought, and what&rsquo;s left over can go to another job.</span>
              <ul>
                {toOrder.map(o => (
                  <li key={o.key}>
                    {o.name}: order {o.order} {one(o.unit, o.order)}, uses {o.key === 'fixings' && o.unit === 'boxes' ? `${o.used.toLocaleString('en-NZ')} screws` : o.used},{' '}
                    {o.key === 'fixings' && o.unit === 'boxes' ? `${o.leftover} screw${o.leftover === 1 ? '' : 's'}` : `${o.leftover} ${one(o.unit, o.leftover)}`} left over
                  </li>
                ))}
              </ul>
            </div>
          )}
          {take && (pricedExtras.length > 0 || unpricedExtras.length > 0 || priced.noLabour) && (
            <p className={css.hint}>
              {pricedExtras.length > 0 && <>{pricedExtras.map(x => x.name).join(', ')} {pricedExtras.length === 1 ? 'goes' : 'go'} on as {pricedExtras.length === 1 ? 'its own line' : 'their own lines'}. </>}
              {unpricedExtras.length > 0 && <><strong>Not added:</strong> {unpricedExtras.map(x => x.name).join(', ')}: set the rate or pick a product in Presenter Setup › Deck Calculator. </>}
              {priced.noLabour && <>No labour rates are set for the deck yet (Presenter Setup › Deck Calculator).</>}
            </p>
          )}
        </StepFlow>
      </div>

      {drawing && (
        <DrawPane initial={answers.measure === 'draw' ? shape : null}
          onCancel={() => setDrawing(false)}
          onUse={s => { setAnswer('shape', s); setDrawing(false); }} />
      )}

      {sheet && (
        <div className={css.sheetOverlay} role="dialog" aria-label="Technical drawing" onClick={() => setSheet(null)}>
          <div className={css.sheet} onClick={e => e.stopPropagation()}>
            <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(sheet)}`} alt="Deck technical drawing" />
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

// ── Measuring ──────────────────────────────────────────────────────────────

function TypedSize({ value, set }) {
  const was = value?.typed || {};
  const [len, setLen] = useState(was.length ?? '');
  const [wid, setWid] = useState(was.width ?? '');
  const L = Number(len); const W = Number(wid);
  const ok = L > 0 && W > 0;
  return (
    <div className={wiz.runsBlock}>
      <div className={wiz.typed}>
        <label className={wiz.typedRow}>
          <span>Length</span>
          <input type="number" inputMode="decimal" min="0" step="0.1" aria-label="Deck length" value={len} onChange={e => setLen(e.target.value)} />
          <em>m</em>
        </label>
        <label className={wiz.typedRow}>
          <span>Width</span>
          <input type="number" inputMode="decimal" min="0" step="0.1" aria-label="Deck width" value={wid} onChange={e => setWid(e.target.value)} />
          <em>m</em>
        </label>
      </div>
      <div className={wiz.runActions}>
        <button type="button" className={wiz.go} disabled={!ok}
          onClick={() => set({ points: [{ x: 0, y: 0 }, { x: L, y: 0 }, { x: L, y: W }, { x: 0, y: W }], typed: { length: L, width: W } })}>
          {ok ? `Next · ${r2(L * W)}m²` : 'Next'}
        </button>
      </div>
    </div>
  );
}

function DrawnShape({ value, onOpen }) {
  return (
    <div className={wiz.runsBlock}>
      {value && (
        <ul className={wiz.runList}>
          <li><span>{value.points.length} edges</span><strong>{r2(areaOfPoly(value.points))}m²</strong></li>
        </ul>
      )}
      <div className={wiz.runActions}>
        <button type="button" className={value ? wiz.ghost : wiz.go} onClick={onOpen}>
          {value ? 'Draw it again' : 'Open the plan'}
        </button>
      </div>
    </div>
  );
}

function DrawPane({ initial, onCancel, onUse }) {
  const [points, setPoints] = useState(initial?.points || []);
  const [closed, setClosed] = useState(!!initial);
  const area = closed && points.length > 2 ? r2(areaOfPoly(points)) : 0;
  return (
    <div className={wiz.drawPane} role="dialog" aria-label="Draw the deck">
      <RunPlanner points={points} closed={closed}
        onChange={({ points: next, closed: shut }) => { setPoints(next); setClosed(!!shut); }}
        colour="#111827" fill showArea minSpanM={8}
        hint="Press and drag out the first edge of the deck. Carry on round and finish on the corner you started at to close it. Type over any measurement to make it exact." />
      <div className={wiz.drawBar}>
        <span className={wiz.drawRead}>
          {area ? `${area}m² · ${points.length} edges` : points.length > 1 ? 'Finish on the corner you started at to close the deck' : 'Nothing drawn yet'}
        </span>
        <button type="button" className={wiz.ghost} onClick={onCancel}>Cancel</button>
        <button type="button" className={wiz.go} disabled={!area} onClick={() => onUse({ points })}>Use this shape</button>
      </div>
    </div>
  );
}

/** Closed outlines in a job's saved drawing: a deck is a closed shape. */
function closedShapes(plan) {
  return shapesOf(plan).map((sh, i) => ({ ...sh, n: i + 1 }))
    .filter(sh => sh.closed && (sh.points || []).length > 2 && areaOfPoly(sh.points) > 0.5);
}

function ExistingDeck({ jobId, value, onUse }) {
  const [list, setList] = useState(null);
  const [choice, setChoice] = useState(null);
  const [shapeId, setShapeId] = useState(null);
  useEffect(() => {
    let gone = false;
    api.get(`/jobs/${jobId}/attachments`)
      .then(r => { if (!gone) setList((r.data || []).filter(a => a.plan_json && shapesOf(a.plan_json).length)); })
      .catch(() => { if (!gone) setList([]); });
    return () => { gone = true; };
  }, [jobId]);
  useEffect(() => { if (list && list.length === 1 && !choice) setChoice(list[0]); }, [list, choice]);
  const shapes = choice ? closedShapes(choice.plan_json) : [];
  useEffect(() => {
    if (!choice) return;
    const sh = closedShapes(choice.plan_json);
    const active = activeIdOf(choice.plan_json);
    setShapeId((sh.find(x => x.id === active) || sh[0])?.id || null);
  }, [choice]);
  const picked = shapes.find(x => x.id === shapeId);
  const title = a => String(a.filename || 'Drawing').replace(/\.svg$/i, '');
  const thumb = a => { try { return planToDataUrl({ ...a.plan_json, title: title(a) }); } catch { return null; } };
  const card = on => ({
    border: on ? '2px solid #1d4ed8' : '1px solid #cbd5e1', background: on ? '#eff6ff' : '#fff',
    borderRadius: 10, padding: 8, cursor: 'pointer', width: 180, textAlign: 'left',
  });

  if (list === null) return <div className={wiz.runsBlock}><p style={{ color: '#64748b' }}>Looking for drawings on this job…</p></div>;
  if (!list.length) {
    return <div className={wiz.runsBlock}><p style={{ color: '#64748b' }}>There are no drawings on this job yet. Go back and enter the size or draw the deck here.</p></div>;
  }
  return (
    <div className={wiz.runsBlock}>
      {value?.label && <p style={{ marginTop: 0 }}>Using <strong>{value.label}</strong>: {r2(areaOfPoly(value.points))}m².</p>}
      {list.length > 1 && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {list.map(a => {
            const src = thumb(a);
            return (
              <button key={a.id} type="button" style={card(choice?.id === a.id)} onClick={() => setChoice(a)}>
                {src && <img src={src} alt="" style={{ width: '100%', height: 110, objectFit: 'contain', background: '#f8fafc', borderRadius: 6 }} />}
                <strong style={{ display: 'block', marginTop: 6, fontSize: 14 }}>{title(a)}</strong>
              </button>
            );
          })}
        </div>
      )}
      {choice && !shapes.length && (
        <p style={{ color: '#b45309' }}>
          Nothing in {title(choice)} is a closed shape. A deck needs its outline closed: open it in the job&rsquo;s drawing tool and finish the outline on the corner it started at.
        </p>
      )}
      {shapes.length > 1 && (
        <>
          <p style={{ margin: '4px 0 0', color: '#475569' }}>This drawing has more than one closed shape. Which is the deck?</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {shapes.map(x => (
              <button key={x.id} type="button" style={{ ...card(shapeId === x.id), width: 'auto' }} onClick={() => setShapeId(x.id)}>
                <strong>Shape {x.n}</strong>
                <span style={{ display: 'block', fontSize: 12, color: '#64748b' }}>{r2(areaOfPoly(x.points))}m², {x.points.length} edges</span>
              </button>
            ))}
          </div>
        </>
      )}
      <div className={wiz.runActions}>
        <button type="button" className={wiz.go} disabled={!picked}
          onClick={() => onUse({ points: picked.points, label: shapes.length > 1 ? `${title(choice)}, shape ${picked.n}` : title(choice) })}>
          Use this drawing
        </button>
      </div>
    </div>
  );
}

// ── Height and frame ─────────────────────────────────────────────────────────

function HeightAsk({ value, set }) {
  const [near, setNear] = useState(value?.near ?? '');
  const [falls, setFalls] = useState(!!value?.far);
  const [far, setFar] = useState(value?.far ?? '');
  const ok = Number(near) > 0 && (!falls || Number(far) > 0);
  const digits = v => v.replace(/[^\d]/g, '');
  return (
    <div className={wiz.runsBlock}>
      <div className={wiz.typed}>
        <label className={wiz.typedRow}>
          <span>{falls ? 'Top edge' : 'Height'}</span>
          <input inputMode="numeric" aria-label="Deck height" value={near} onChange={e => setNear(digits(e.target.value))} />
          <em>mm</em>
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, color: '#475569' }}>
          <input type="checkbox" checked={falls} onChange={e => setFalls(e.target.checked)} />
          The ground falls away
        </label>
        {falls && (
          <label className={wiz.typedRow}>
            <span>Far edge</span>
            <input inputMode="numeric" aria-label="Height at the far edge" value={far} onChange={e => setFar(digits(e.target.value))} />
            <em>mm</em>
          </label>
        )}
      </div>
      <div className={wiz.runActions}>
        <button type="button" className={wiz.go} disabled={!ok}
          onClick={() => set({ near: Number(near), far: falls ? Number(far) : null })}>Next</button>
      </div>
    </div>
  );
}

// A check, not a question (Kyle, 30/12/2026): the joists are 150x50 at the
// decking's spacing, and the bearer is the one that costs least at this
// height. The screen says so, and why; another bearer can be picked.
function FrameAsk({ value, set, take }) {
  const [bearer, setBearer] = useState(value?.bearer || null);
  if (!take) return <div className={wiz.runsBlock}><p style={{ color: '#64748b' }}>Answer the questions above first.</p></div>;
  const auto = take.bearerChoice.auto;
  const pick = bearer || auto;
  const opt = take.bearerChoice.options.find(o => o.key === pick);
  const row = { display: 'flex', gap: 10, alignItems: 'baseline', padding: '6px 0', borderBottom: '1px solid #e2e8f0', fontSize: 15 };
  return (
    <div className={wiz.runsBlock} data-testid="frame-check">
      <div style={row}><strong style={{ minWidth: 80 }}>Joists</strong>
        <span>{take.joist.size} at {take.joistSpacingMm}mm centres, spanning up to {(take.joists.maxSpanMm / 1000).toFixed(1)}m between bearers</span></div>
      <div style={row}><strong style={{ minWidth: 80 }}>Bearers</strong>
        <span>{opt?.label}, {take.bearers.count} lines about {(take.bearers.spacingMm / 1000).toFixed(2)}m apart, piles every {((opt?.pileSpacingMm || 0) / 1000).toFixed(1)}m ({opt?.piles} piles)
          {pick === auto && <em style={{ color: '#64748b' }}> · {take.bearerChoice.why.toLowerCase()}</em>}</span></div>
      <div role="radiogroup" aria-label="Bearer" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        {take.bearerChoice.options.map(o => (
          <button key={o.key} type="button" role="radio" aria-checked={pick === o.key} disabled={!o.fits}
            onClick={() => setBearer(o.key === auto ? null : o.key)}
            style={{
              border: pick === o.key ? '2px solid #1d4ed8' : '1px solid #cbd5e1', background: pick === o.key ? '#eff6ff' : '#fff',
              borderRadius: 8, padding: '6px 10px', cursor: o.fits ? 'pointer' : 'not-allowed', opacity: o.fits ? 1 : 0.5, textAlign: 'left',
            }}>
            <strong style={{ display: 'block' }}>{o.label}{o.key === auto ? ' (picked)' : ''}</strong>
            <span style={{ fontSize: 12, color: '#64748b' }}>{o.fits ? `${o.piles} piles at ${(o.pileSpacingMm / 1000).toFixed(1)}m` : 'Too deep for this height'}</span>
          </button>
        ))}
      </div>
      <div className={wiz.runActions}>
        <button type="button" className={wiz.go} onClick={() => set({ bearer })}>Next</button>
      </div>
    </div>
  );
}

function OldDeckSize({ value, set, startM2 }) {
  const [m2, setM2] = useState(value ?? (startM2 || ''));
  const ok = Number(m2) > 0;
  return (
    <div className={wiz.runsBlock}>
      <div className={wiz.typed}>
        <label className={wiz.typedRow}>
          <span>Area</span>
          <input type="number" inputMode="decimal" min="0" step="0.5" aria-label="Old deck area" value={m2} onChange={e => setM2(e.target.value)} />
          <em>m²</em>
        </label>
      </div>
      <div className={wiz.runActions}>
        <button type="button" className={wiz.go} disabled={!ok} onClick={() => set(Number(m2))}>{ok ? `Next · ${m2}m²` : 'Next'}</button>
      </div>
    </div>
  );
}

// ── The pictures on the answers ─────────────────────────────────────────────

// A decking's own picture: the deck photo from Setup, else its Price List
// product's (Kyle, 2/1/2027). Neither, or not loading: `fallback`.
function DeckingPicture({ board, fallback }) {
  const ids = [board.mediaProductId, board.productId].filter(Boolean);
  return ids.reduceRight((after, id) => (
    <ProductImage productId={id} alt="" className={css.swatch} fallback={after} />
  ), fallback);
}

function BoardGlyph({ board, stained = false }) {
  const fill = board.kind === 'ekodeck' ? '#6b5a4a' : stained || board.hard ? '#8b4513' : '#d6b58a';
  const n = board.widthMm && board.widthMm < 120 ? 7 : 5;
  const h = 64 / n;
  return (
    <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
      <rect x="6" y="6" width="108" height="84" rx="6" fill="#fff" stroke="#e2e8f0" strokeWidth="2" />
      {Array.from({ length: n }, (_, i) => (
        <rect key={i} x="16" y={16 + i * h} width="88" height={h - 2} rx="1.5" fill={fill} />
      ))}
    </svg>
  );
}

function LayoutGlyph({ frame = false, across = true, old = false, none = false }) {
  const boards = [];
  if (!none && !old) {
    for (let i = 0; i < 6; i++) {
      boards.push(across
        ? <rect key={i} x={frame ? 26 : 18} y={(frame ? 26 : 18) + i * (frame ? 7.5 : 10)} width={frame ? 68 : 84} height={frame ? 6 : 8} fill="#c8a27a" />
        : <rect key={i} x={(frame ? 26 : 18) + i * (frame ? 11.5 : 14)} y={frame ? 26 : 18} width={frame ? 10 : 12} height={frame ? 46 : 62} fill="#c8a27a" />);
    }
  }
  return (
    <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
      <rect x="6" y="6" width="108" height="84" rx="6" fill="#fff" stroke="#e2e8f0" strokeWidth="2" />
      {frame && <rect x="16" y="16" width="88" height="64" fill="none" stroke="#8b5e34" strokeWidth="7" />}
      {boards}
      {old && (
        <g stroke="#78350f" strokeWidth="5" strokeLinecap="round">
          <path d="M22 70 L44 30 M50 72 L70 26 M76 70 L98 34" />
          <path d="M18 52 L102 46" stroke="#a16207" />
        </g>
      )}
      {none && <rect x="18" y="18" width="84" height="62" fill="none" stroke="#cbd5e1" strokeWidth="2" strokeDasharray="5 4" />}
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
