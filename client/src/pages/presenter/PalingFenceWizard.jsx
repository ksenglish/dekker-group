import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { usePresenterQuote, addToQuote } from './presenterQuote';
import api from '../../lib/api';
import RunPlanner, { segmentsOf } from '../../components/plan/RunPlanner';
import usePlan from '../../components/plan/usePlan';
import StepFlow, { visibleSteps, reachedThrough } from '../../components/calc/StepFlow';
import CalcResult from '../../components/calc/CalcResult';
import { quoteFromBom, kitFromBom, describeBom } from '../../components/calc/bomToQuote';
import {
  takeOff, priceUp, readSpec, quoteWording, gatesFor, priceGate, gateWording, gateName,
  STYLE_KEYS, styleTakeOff, priceStyle, styleWording, combineWording,
  oldFence, demolitionLine, pickBins, disposalLine, paintingLine,
  urbanModels, modelTakeOff, priceModel, modelFinishes,
  timberLabour, claddingGaps, CLADDING_WORDS, FIXING_WORDS,
} from './palingFence';
import { fenceDrawingSvg, drawingNumber, svgToPng } from './fenceDrawing';
import { planFor, compareOptions, coloursFor, finishColour } from './fenceOptions';
import FencePhoto from './FencePhoto';
import MapMeasure from './MapMeasure';
import { getMapsKey } from '../../lib/googleMaps';
import { FenceGlyph, MeasureGlyph, StyleGlyph } from './palingArt';
import { segmentsOf as planSegments } from '../../components/plan/planGeometry';
import { shapesOf, activeIdOf, drawnShapes } from '../../components/plan/planShapes';
import { planToDataUrl } from '../../components/plan/planSvg';
import styles from './PalingFenceWizard.module.css';

// Quoting a fence, one question at a time.
//
// The Fence calculator (Kyle, 27/12/2026; it was the Timber Paling Fence).
// It asks how the fence is measured (typed, drawn, or a drawing already on
// the job), then the style: timber paling as before, or aluminium, chain link
// or composite, each counted the Urban Group way and priced off its own parts
// in Presenter Setup. Taking an old fence out, a skip bin for it, and painting
// or staining a timber fence are each their own line on the quote, like gates.
//
// Timber paling (Kyle, 28/12/2026): the top cap is asked first (none, the
// 65 x 35 grooved cap or a 100 x 50), then standard or alternating panels,
// then the gap between palings. The other styles offer every Urban Group
// model on the Price List. The technical drawing is drawn on the spot from
// the picks (fenceDrawing.js), shown under the questions as they're answered,
// and goes on the quote as the line's technical drawing.
//
// What follows is how the timber paling questions came to be.
//
// The same take-off as before — palingFence.js is untouched, and the numbers
// this produces are the numbers that calculator produced. What is different is
// the asking. A grid of five fields at once is fine for somebody who already
// knows what a rail is; in front of a customer, on a phone, it is a form to be
// got through rather than a conversation.
//
// So each question fills the screen with the answers drawn to scale, and the
// ones that do not apply are never asked — nobody is asked how wide the
// gateway is on a fence with no gateway in it.
//
// How we build it is still not in here. Post spacing, embedment, rails per
// height and which Price List item each part is all come from Presenter Setup.

const money = cents => (cents / 100).toLocaleString('en-NZ', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});

// A new run starts blank, not at a length nobody measured (Kyle, 26/12/2026).
const NEW_RUN_M = 0;

// publicConfig: the online calculator customers use (Kyle, 28/12/2026),
// given its price list by the server ({ spec, products, logo, googleMapsKey,
// showPrices }) instead of loading the signed-in app's; it ends with "email it
// to me" and "book a pre-inspection" (PublicFinish) instead of the quote.
// The questions whose options are tried on the drawing before being picked.
const DRAWN_STEPS = new Set(['style', 'cladding', 'cap', 'layout', 'gap', 'cladGap', 'fixing', 'railFix', 'height', 'finish', 'colour']);

// inHouse: Build Your Fence in the Sales Presenter (Kyle, 28/12/2026), the
// customer's page used on a job: the Price List's own products and costs, and
// the quote buttons under the customer's finish.
export default function PalingFenceWizard({ jobId, onPick, onQuantityChange, publicConfig = null, PublicFinish = null, inHouse = false }) {
  const [spec, setSpec] = useState(() => readSpec(null));
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  // The logo for the drawing's title block: the default document theme's.
  const [logo, setLogo] = useState(null);

  const [answers, setAnswers] = useState({});
  const [drawing, setDrawing] = useState(false);
  // The drawing pad: as many separate lines as the fence has (Kyle,
  // 29/12/2026), and every one of them is fence.
  const pad = usePlan(null);
  const clearPad = pad.setPlan;
  const setPoints = useCallback(() => clearPad({ points: [], closed: false, objects: [] }), [clearPad]);
  const padRuns = useMemo(() => drawnShapes(pad.shapes)
    .flatMap(sh => segmentsOf(sh.points, sh.closed).map(x => Math.round(x.metres * 100) / 100))
    .filter(m => m > 0), [pad.shapes]);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [made, setMade] = useState(null);
  // The drawing the runs were taken from, when they came off the job's.
  const [fromDrawing, setFromDrawing] = useState('');
  // The quote this calculator adds to: the one the presenter was opened from,
  // else the one its first item raised. Each item is its own line on it.
  const quoteCtx = usePresenterQuote();
  const quoteTarget = useRef(null);

  // The Google Maps key, for measuring on the satellite map; none, no map.
  const [mapsKey, setMapsKey] = useState(publicConfig ? (publicConfig.googleMapsKey || null) : null);
  const [mapOpen, setMapOpen] = useState(false);
  const [siteAddress, setSiteAddress] = useState('');
  const hidePrices = !!publicConfig && publicConfig.showPrices === false;
  // The job's site, so the satellite picture opens on it (Kyle, 2/1/2027).
  const [sitePlace, setSitePlace] = useState(null);
  useEffect(() => {
    if (publicConfig) return undefined;
    let live = true;
    getMapsKey().then(k => { if (live) setMapsKey(k); });
    if (jobId) {
      api.get(`/jobs/${jobId}`).then(r => {
        if (!live) return;
        const lat = Number(r.data?.site_lat); const lng = Number(r.data?.site_lng);
        if (Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng)) setSitePlace({ lat, lng });
        if (r.data?.site_address) setSiteAddress(a => a || r.data.site_address);
      }).catch(() => {});
    }
    return () => { live = false; };
  }, [publicConfig, jobId]);

  useEffect(() => {
    if (publicConfig && !inHouse) {
      setSpec(readSpec(publicConfig.spec || {}));
      setProducts(publicConfig.products || []);
      if (publicConfig.logo) setLogo(publicConfig.logo);
      setLoading(false);
      return;
    }
    Promise.all([
      api.get('/settings/paling-fence').then(r => r.data).catch(() => ({})),
      api.get('/products').then(r => r.data).catch(() => []),
    ]).then(([stored, list]) => {
      setSpec(readSpec(stored));
      setProducts(list);
    }).finally(() => setLoading(false));
    api.get('/settings/themes').then(r => {
      const list = (r.data || []).filter(t => !t.archived);
      const t = list.find(x => x.isDefault) || list[0];
      if (t?.logoBase64) setLogo(t.logoBase64);
    }).catch(() => {});
  }, [publicConfig, inHouse]);
  // Every Urban Group model on the Price List.
  const catalogue = useMemo(() => urbanModels(products), [products]);

  const setAnswer = useCallback((id, value) => {
    setMade(null);
    setAnswers(a => {
      const next = { ...a, [id]: value };
      // Changing how it is measured throws away what was measured the other
      // way. Keeping it would price a drawn fence off typed lengths nobody
      // can see any more.
      if (id === 'measure' && a.measure !== value) { delete next.runs; setPoints([]); setFromDrawing(''); }
      // Another style has its own heights, gates, and no cap or paint unless
      // it's timber.
      if (id === 'style' && a.style !== value) {
        delete next.height; delete next.cap; delete next.gatePicks; delete next.paint;
        delete next.layout; delete next.gap; delete next.model; delete next.finish; delete next.colour;
        delete next.cladding; delete next.cladGap; delete next.fixing; delete next.railFix;
      }
      // Palings, battens or slats (Kyle, 30/12/2026): each asks its own
      // questions. The grooved cap and alternating bays are a paling fence's.
      if (id === 'cladding' && a.cladding !== value) {
        delete next.cladGap; delete next.fixing; delete next.gap; delete next.layout; delete next.railFix;
        if (value !== 'paling' && a.cap === 'grooved') delete next.cap;
      }
      // Alternating bays are always built with the rails between the posts.
      if (id === 'layout' && value === 'alternating') delete next.railFix;
      // Alternating panels always have the 100 x 50 cap; another cap is a
      // standard fence. Overlapping palings can't go under a cap.
      if (id === 'layout' && value === 'alternating') { next.cap = 'flat'; if (a.gap === 'overlap') delete next.gap; }
      if (id === 'cap' && value !== 'flat' && a.layout === 'alternating') next.layout = 'standard';
      if (id === 'cap' && value !== 'none' && a.gap === 'overlap') delete next.gap;
      // A different model has its own heights and colours.
      if (id === 'model' && a.model !== value) { delete next.height; delete next.finish; delete next.gatePicks; }
      if (id === 'height' && a.height !== value) delete next.finish;
      // No old fence: nothing to size or get rid of.
      if (id === 'demolish' && !value) { delete next.oldFence; delete next.dispose; }
      if (id === 'oldFence') delete next.dispose;
      // No gateways means there is no width to remember. Left behind it comes
      // back the next time one is added, as a number nobody chose.
      if (id === 'gates' && !value) { delete next.gateWidth; delete next.gatePicks; }
      // A different number of gateways, or a different height, is a different
      // set of gates to pick.
      if (id === 'gates' && a.gates !== value) { delete next.gatePicks; delete next.gateAt; }
      if (id === 'runs') delete next.gateAt;
      if (id === 'paint' && !(Number(value) > 0)) delete next.colour;
      if (id === 'height' && a.height !== value) delete next.gatePicks;
      return next;
    });
  }, [setPoints]);

  // ── The questions ─────────────────────────────────────────────────────────
  const steps = useMemo(() => {
    const timber = answers.style === 'timber';
    const styleSpec = !timber && answers.style ? spec.styles[answers.style] : null;
    const model = !timber && answers.model && answers.model !== 'parts'
      ? catalogue.models.find(m => m.range === answers.model) : null;
    const heights = model ? model.heights.map(mm => ({ mm }))
      : styleSpec ? styleSpec.heights : spec.heights;
    const finishes = model && answers.height ? modelFinishes(model, answers.height) : [];
    const glyphH = answers.height || 1800;
    const tallest = Math.max(2000, ...heights.map(h => h.mm));
    const old = answers.oldFence ? oldFence(answers.oldFence) : null;
    const bins = old ? pickBins({ old, spec }) : null;
    const fenceLength = (answers.runs || []).reduce((t, m) => t + (m > 0 ? m : 0), 0);
    return [
      {
        id: 'measure',
        // The first question (Kyle, 27/12/2026): type, draw, or a drawing
        // already on the job.
        question: 'Enter the measurements, draw, or use an existing drawing?',
        hint: 'Drawing it keeps the corners, which is what decides the posts.',
        kind: 'choice',
        options: [
          { value: 'type', label: 'Enter the measurements',
            sub: 'One run at a time, in metres', node: <MeasureGlyph kind="type" /> },
          { value: 'draw', label: 'Draw the fence line',
            sub: 'Press and drag out each run', node: <MeasureGlyph kind="draw" /> },
          ...(mapsKey ? [{ value: 'map', label: 'Measure on the map',
            sub: 'Find the address and draw over its satellite picture', node: <MeasureGlyph kind="draw" /> }] : []),
          ...(jobId ? [{ value: 'existing', label: 'Use an existing drawing',
            sub: 'A fence sketched in the job\'s drawing tool', node: <MeasureGlyph kind="existing" /> }] : []),
        ],
      },
      {
        id: 'runs',
        question: answers.measure === 'draw' ? 'Draw the fence line'
          : answers.measure === 'map' ? 'Measure it on the map'
            : answers.measure === 'existing' ? 'Which drawing?' : 'How long is each run?',
        hint: answers.measure === 'map'
          ? 'Find the address, then draw the fence over its satellite picture, to scale.'
          : answers.measure === 'draw'
          ? 'Drag the next run off the end of the last one. Type over any measurement to make it exact.'
          : answers.measure === 'existing'
            ? 'The drawings saved on this job. Pick the one with the fence on it.'
            : 'A run is a straight length between corners. Add one for each.',
        kind: 'custom',
        render: ({ value, set }) => (answers.measure === 'draw' || answers.measure === 'map'
          ? <DrawnRuns value={value} onOpen={() => (answers.measure === 'map' ? setMapOpen(true) : setDrawing(true))}
            openLabel={answers.measure === 'map' ? 'Open the map' : null} />
          : answers.measure === 'existing'
            ? <ExistingDrawing jobId={jobId} value={value} picked={fromDrawing}
              onUse={(runList, label) => { setFromDrawing(label); set(runList); }} />
            : <TypedRuns value={value} set={set} />),
      },
      {
        id: 'style',
        question: 'Which style of fence?',
        hint: 'Timber paling is built from posts, rails and palings. The others are priced off the parts set up for them in Presenter Setup.',
        kind: 'choice',
        options: [
          { value: 'timber', label: 'Timber', sub: 'Palings, battens or slats',
            node: <FenceGlyph heightMm={1800} rails={3} tallestMm={2000} /> },
          ...STYLE_KEYS.map(k => ({
            value: k, label: spec.styles[k].label, sub: spec.styles[k].sub, node: <StyleGlyph kind={k} />,
          })),
        ],
      },
      {
        id: 'cladding',
        // Palings, battens or slats (Kyle, 30/12/2026).
        when: a => a.style === 'timber',
        question: 'Palings, battens or slats?',
        hint: 'Battens are 50 x 50 standing up on the rails. Slats are 90 x 19 laid across the posts, with posts at 1m centres and no rails.',
        kind: 'choice',
        options: [
          { value: 'paling', label: 'Palings', sub: 'Posts, rails and palings', node: <FenceGlyph heightMm={1800} rails={3} tallestMm={2000} /> },
          { value: 'batten', label: 'Battens', sub: `${spec.rules.battenWidthMm} x ${spec.rules.battenDepthMm} on the rails`, node: <CladGlyph kind="batten" /> },
          { value: 'slat', label: 'Slats', sub: `${spec.rules.slatWidthMm} x ${spec.rules.slatDepthMm} across the posts`, node: <CladGlyph kind="slat" /> },
        ],
      },
      {
        id: 'cap',
        // The top cap first (Kyle, 28/12/2026).
        when: a => a.style === 'timber' && !!a.cladding,
        question: 'Which top cap?',
        hint: 'A cap along the top finishes the line and keeps the weather off the end grain.',
        kind: 'choice',
        options: [
          { value: 'none', label: 'No cap', sub: 'Palings run to the top',
            node: <FenceGlyph heightMm={glyphH} rails={3} tallestMm={2050} /> },
          ...(answers.cladding && answers.cladding !== 'paling' ? [] : [
            { value: 'grooved', label: '65 x 35 grooved cap', sub: 'Palings 10mm into the groove',
              node: <FenceGlyph heightMm={glyphH} rails={3} cap tallestMm={2050} /> }]),
          { value: 'flat', label: '100 x 50 cap', sub: `On top of the posts and ${answers.cladding === 'batten' ? 'battens' : answers.cladding === 'slat' ? 'slats' : 'palings'}`,
            node: <FenceGlyph heightMm={glyphH} rails={3} cap tallestMm={2050} /> },
        ],
      },
      {
        id: 'layout',
        // The good-neighbour fence (Kyle, 28/12/2026).
        when: a => a.style === 'timber' && a.cladding === 'paling',
        question: 'Standard or alternating panels?',
        hint: 'Alternating: the palings swap sides every bay and cover the posts, so it looks finished from both sides. Built on 100 x 75 posts with a 100 x 50 cap.',
        kind: 'choice',
        options: [
          { value: 'standard', label: 'Standard', sub: 'Palings on the street side',
            node: <FenceGlyph heightMm={glyphH} rails={3} cap={answers.cap && answers.cap !== 'none'} tallestMm={2050} /> },
          { value: 'alternating', label: 'Alternating', sub: 'Good-neighbour, 100 x 50 cap',
            node: <AltGlyph /> },
        ],
      },
      {
        id: 'gap',
        when: a => a.style === 'timber' && a.cladding === 'paling',
        question: 'The gap between palings?',
        hint: answers.cap && answers.cap !== 'none'
          ? 'Under a cap the palings are butted or gapped; overlapping isn\'t offered.'
          : 'Overlapping is 50mm over each 150mm paling, so no gaps at all.',
        kind: 'choice',
        options: [
          { value: 'butted', label: 'Butted', sub: 'Palings touching', node: <GapGlyph gap="butted" /> },
          { value: 'gap25', label: '25mm gap', sub: 'Lets the wind through', node: <GapGlyph gap="gap25" /> },
          ...(answers.cap && answers.cap !== 'none' ? [] : [
            { value: 'overlap', label: 'Overlapping', sub: '50mm overlap', node: <GapGlyph gap="overlap" /> }]),
        ],
      },
      {
        id: 'cladGap',
        // 10, 25 or 50mm (Kyle, 30/12/2026); the list is in Presenter Setup.
        when: a => a.style === 'timber' && (a.cladding === 'batten' || a.cladding === 'slat'),
        question: answers.cladding === 'slat' ? 'The gap between slats?' : 'The gap between battens?',
        hint: 'Set in Presenter Setup › Fence calculator.',
        kind: 'choice',
        options: claddingGaps(spec, answers.cladding).map(mm => ({
          value: mm, label: `${mm}mm`,
          sub: answers.cladding === 'slat' ? `${Math.ceil(((answers.height || 1800) + mm) / (spec.rules.slatWidthMm + mm) - 1e-9)} slats high` : `${(1000 / (spec.rules.battenWidthMm + mm)).toFixed(1)} battens a metre`,
          node: <CladGlyph kind={answers.cladding} gapMm={mm} />,
        })),
      },
      {
        id: 'fixing',
        // Nails or screws (Kyle, 30/12/2026): screwing them on takes longer,
        // and its own labour rate says how much.
        when: a => a.style === 'timber' && (a.cladding === 'batten' || a.cladding === 'slat'),
        question: 'Nailed or screwed?',
        hint: 'Screwed takes longer to put on: its own labour rate in Presenter Setup.',
        kind: 'choice',
        options: [
          { value: 'nails', label: 'Nails', sub: FIXING_WORDS.nails, node: <CladGlyph kind={answers.cladding} /> },
          { value: 'screws', label: 'Screws', sub: FIXING_WORDS.screws, node: <CladGlyph kind={answers.cladding} /> },
        ],
      },
      {
        id: 'railFix',
        // On the face of the posts, or cut in between them (Kyle, 30/12/2026).
        when: a => a.style === 'timber' && !!a.cladding && a.cladding !== 'slat' && a.layout !== 'alternating',
        question: 'How do the rails go on?',
        hint: 'On the face, long lengths run on over the posts. Cut between the posts, every bay has its own pieces and it takes longer.',
        kind: 'choice',
        options: [
          { value: 'face', label: 'Fixed to the face', sub: 'Of the posts: the standard fence', node: <RailGlyph between={false} /> },
          { value: 'between', label: 'Cut between posts', sub: 'Each bay fitted, skew-screwed', node: <RailGlyph between /> },
        ],
      },
      {
        id: 'model',
        // Every Urban Group model under each style (Kyle, 28/12/2026).
        when: a => a.style && a.style !== 'timber' && catalogue.models.length > 0,
        question: 'Which model?',
        hint: 'Every Urban Group model on the Price List. Its panels, posts and prices come from there.',
        kind: 'custom',
        render: ({ value, set }) => (
          <ModelPick models={catalogue.models} value={value} set={set}
            partsLabel={`${styleSpec?.label || 'This style'}, priced off the parts in Presenter Setup`} />
        ),
      },
      {
        id: 'height',
        question: 'How high?',
        hint: timber
          ? (answers.cladding === 'slat' ? 'Ground to the top slat.' : `Ground to the top of the ${answers.cladding === 'batten' ? 'battens' : 'palings'}. The rails come with the height.`)
          : 'Ground to the top of the fence.',
        kind: 'choice',
        options: heights.map(h => ({
          value: h.mm,
          label: `${(h.mm / 1000).toFixed(1)}m`,
          sub: timber ? (answers.cladding === 'slat' ? 'No rails' : `${h.rails} ${h.rails === 1 ? 'rail' : 'rails'}`) : (model ? model.range : styleSpec?.label),
          node: timber
            ? <FenceGlyph heightMm={h.mm} rails={h.rails} tallestMm={tallest} />
            : <StyleGlyph kind={answers.style} />,
        })),
      },
      {
        id: 'finish',
        when: () => finishes.length > 1,
        question: 'Which colour?',
        hint: `The colours the ${model?.range || 'model'} comes in at this height.`,
        kind: 'choice',
        options: finishes.map(f => ({ value: f, label: f, sub: model?.range, node: <StyleGlyph kind={answers.style} /> })),
      },
      {
        id: 'gates',
        question: 'Any gateways in it?',
        hint: 'The gap left for a gate. What hangs in it is its own line on the quote — this is the hole and the posts either side.',
        kind: 'choice',
        options: [
          { value: 0, label: 'None', sub: 'A continuous run',
            node: <FenceGlyph heightMm={answers.height || 1800} rails={3} tallestMm={tallest} /> },
          { value: 1, label: 'One', sub: 'A single gateway',
            node: <FenceGlyph heightMm={answers.height || 1800} rails={3} gap tallestMm={tallest} /> },
          { value: 2, label: 'Two', sub: 'Two gateways',
            node: <FenceGlyph heightMm={answers.height || 1800} rails={3} gap tallestMm={tallest} /> },
          { value: 3, label: 'Three', sub: 'Three gateways',
            node: <FenceGlyph heightMm={answers.height || 1800} rails={3} gap tallestMm={tallest} /> },
        ],
      },
      {
        id: 'gateWidth',
        // Only where there is a gateway to be wide. This is the branch: a
        // fence with none is never asked, and never has to answer "0".
        when: a => Number(a.gates) > 0,
        question: Number(answers.gates) > 1 ? 'How wide is each gateway?' : 'How wide is the gateway?',
        hint: 'The opening itself, post to post. 0.9m for a path, 3.6m for a drive.',
        kind: 'number',
        unit: 'm',
        min: 0.3,
        max: 12,
        step: 0.1,
        // Blank, not a grey 0.9 that reads as an answer (Kyle, 26/12/2026).
        placeholder: '',
      },
      {
        id: 'gatePicks',
        // What hangs in each gateway (Kyle, 26/12/2026): range › brand ›
        // model, the hinge side and the swing. Each gate is its own line on
        // the quote.
        when: a => Number(a.gates) > 0,
        question: Number(answers.gates) > 1 ? 'Which gates?' : 'Which gate?',
        hint: 'Pick the gate for each gateway, which side it hinges on as seen from the street, and which way it opens. Or leave a gateway as an opening only.',
        kind: 'custom',
        render: ({ value, set }) => (
          <GatePicks count={Number(answers.gates) || 0} options={gatesFor(spec, answers.height)
            // A timber gate in an aluminium fence is a trap, not a choice.
            .filter(g => timber || !/timber/i.test(g.range))}
            value={value} set={set} products={products} spec={spec} />
        ),
      },
      {
        id: 'paint',
        // Timber only (Kyle, 27/12/2026), priced by the square metre.
        when: a => a.style === 'timber',
        question: 'Painting or staining?',
        hint: spec.painting.perM2 > 0
          ? `$${money(Math.round(spec.painting.perM2 * 100))} a square metre of fence face, its own line on the quote.`
          : 'Its own line on the quote. Set the rate per square metre in Presenter Setup.',
        kind: 'choice',
        options: [
          { value: 0, label: 'No', sub: 'Left as it is', node: <FenceGlyph heightMm={answers.height || 1800} rails={3} tallestMm={2000} /> },
          { value: 1, label: 'Yes, one side',
            sub: fenceLength && answers.height ? `${(fenceLength * answers.height / 1000).toFixed(1)}m²` : 'The street side',
            node: <FenceGlyph heightMm={answers.height || 1800} rails={3} tallestMm={2000} /> },
          { value: 2, label: 'Yes, both sides',
            sub: fenceLength && answers.height ? `${(fenceLength * answers.height / 1000 * 2).toFixed(1)}m²` : 'Both faces',
            node: <FenceGlyph heightMm={answers.height || 1800} rails={3} tallestMm={2000} /> },
        ],
      },
      {
        id: 'colour',
        // The stain on a timber fence or the powder coat on one built off its
        // parts (Kyle, 28/12/2026); a model's colour is its own question.
        // Changes the drawing, and is named on the quote.
        when: a => (a.style === 'timber' ? Number(a.paint) > 0 : !!a.style && (!a.model || a.model === 'parts')),
        question: timber ? 'Which stain colour?' : 'Which colour?',
        hint: 'Shown on the drawing as a guide, and named on the quote. The final colour is confirmed before we start.',
        kind: 'choice',
        options: coloursFor(timber ? 'timber' : 'metal', spec).map(c => ({
          value: c.name, label: c.name, sub: c.hex ? (timber ? 'Stain' : 'Powder coat') : 'Left natural',
          node: <Swatch hex={c.hex} />,
        })),
      },
      {
        id: 'demolish',
        question: 'Demolishing an existing fence?',
        hint: 'Taking the old one out is its own line on the quote, by the metre.',
        kind: 'choice',
        options: [
          { value: true, label: 'Yes', sub: 'An old fence comes out first', node: <FenceGlyph heightMm={1500} rails={2} gap tallestMm={2000} /> },
          { value: false, label: 'No', sub: 'Nothing to take out', node: <FenceGlyph heightMm={0} rails={0} tallestMm={2000} /> },
        ],
      },
      {
        id: 'oldFence',
        when: a => a.demolish === true,
        question: 'How much fence comes out?',
        hint: 'Its length in metres, or its face in square metres, and how high it is.',
        kind: 'custom',
        render: ({ value, set }) => (
          <OldFenceSize value={value} set={set} lengthM={fenceLength} heightM={(answers.height || 1800) / 1000} />
        ),
      },
      {
        id: 'dispose',
        when: a => a.demolish === true,
        question: 'A skip bin to get rid of it?',
        hint: old ? `About ${old.m2}m² of old fence, roughly ${bins?.volume ?? 0}m³ once it's broken up.` : '',
        kind: 'choice',
        options: [
          { value: true,
            label: bins ? `Yes, ${bins.count > 1 ? `${bins.count} × ` : ''}${bins.bin.m3}m³ bin` : 'Yes',
            sub: bins && bins.bin.price > 0 ? `$${money(Math.round(bins.bin.price * 100) * bins.count)} + GST` : 'Its own line on the quote',
            node: <BinGlyph /> },
          { value: false, label: 'No', sub: 'It goes another way', node: <FenceGlyph heightMm={0} rails={0} tallestMm={2000} /> },
        ],
      },
    ];
  }, [spec, products, catalogue, jobId, fromDrawing, mapsKey, answers.measure, answers.style, answers.height, answers.gates, answers.runs, answers.oldFence, answers.cap, answers.model, answers.cladding]);

  // Every question that applies, answered. Until then there is no take-off:
  // a half-answered form has no price, and showing one for the height it
  // happened to default to is worse than showing nothing.
  const done = useMemo(() => {
    const shown = visibleSteps(steps, answers);
    return reachedThrough(shown, answers) >= shown.length;
  }, [steps, answers]);

  // ── The take-off ──────────────────────────────────────────────────────────
  const runs = useMemo(() => (answers.runs || []).filter(m => m > 0), [answers.runs]);
  const isTimber = answers.style === 'timber';
  const usingModel = !isTimber && !!answers.model && answers.model !== 'parts';
  const plan = useMemo(() => {
    if (!done) return null;
    const common = {
      runs, heightMm: answers.height, spec,
      openings: Number(answers.gates) || 0,
      openingWidthMm: Math.round((Number(answers.gateWidth) || 0) * 1000),
    };
    if (isTimber) {
      return takeOff({ ...common, cap: answers.cap, layout: answers.layout, gap: answers.gap,
        cladding: answers.cladding, cladGap: answers.cladGap, fixing: answers.fixing, railFix: answers.railFix });
    }
    if (usingModel) {
      return modelTakeOff({ ...common, catalogue, range: answers.model, finish: answers.finish || null, styleKey: answers.style });
    }
    return styleTakeOff({ ...common, styleKey: answers.style });
  }, [done, isTimber, usingModel, catalogue, runs, answers.height, answers.cap, answers.layout, answers.gap,
    answers.cladding, answers.cladGap, answers.fixing, answers.railFix,
    answers.model, answers.finish, answers.gates, answers.gateWidth, answers.style, spec]);

  const total = useMemo(() => (isTimber ? priceUp({ plan, spec, products })
    : usingModel ? priceModel({ plan, spec, products }) : priceStyle({ plan, spec, products })),
  [isTimber, usingModel, plan, spec, products]);

  // An option tried on before it's picked (Kyle, 28/12/2026): drawn, and
  // priced, as if it were the answer, until Next makes it one.
  const [trying, setTrying] = useState(null);
  const view = useMemo(() => (trying ? { ...answers, [trying.id]: trying.value } : answers), [answers, trying]);
  const vTimber = view.style === 'timber';
  const vModel = !vTimber && !!view.model && view.model !== 'parts';
  const vPlan = trying ? null : plan;

  // The technical drawing, from whatever has been picked so far (Kyle,
  // 28/12/2026): shown once there's a style, and redrawn as answers come in.
  // The colour picked, as something to draw with.
  const colour = useMemo(() => {
    if (!view.style) return null;
    if (vModel) return finishColour(view.finish || vPlan?.finish);
    const c = coloursFor(vTimber ? 'timber' : 'metal', spec).find(x => x.name === view.colour);
    return c && c.hex ? c : null;
  }, [view.style, view.finish, view.colour, vModel, vTimber, vPlan, spec]);
  // A gate in the drawing once there's a gateway (Kyle, 28/12/2026).
  const drawGate = useMemo(() => (Number(view.gates) > 0 && Number(view.gateWidth) > 0
    ? { widthMm: Math.round(Number(view.gateWidth) * 1000) } : null), [view.gates, view.gateWidth]);

  const drawPicks = useMemo(() => {
    if (!view.style) return null;
    if (vTimber) {
      return { kind: 'timber', spec, heightMm: view.height || 1800, cap: view.cap || 'none',
        layout: view.layout || 'standard', gap: view.gap || 'butted', gate: drawGate, colour,
        cladding: view.cladding || 'paling', cladGap: view.cladGap ?? null, fixing: view.fixing || 'nails', railFix: view.railFix || 'face' };
    }
    const model = vModel ? catalogue.models.find(m => m.range === view.model) : null;
    const panel = vPlan?.panel;
    return {
      kind: view.style, spec, heightMm: view.height || model?.heights?.[0] || 1800,
      panelWidthMm: panel?.widthMm || (model ? Math.max(...model.panels.map(p => p.widthMm)) : null),
      postMm: vPlan?.post?.sectionMm || null,
      model: model?.range || null, finish: view.finish || panel?.finish || null,
      title: vPlan?.title || null,
      gate: drawGate, colour,
    };
  }, [view.style, view.height, view.cap, view.layout, view.gap, view.model, view.finish,
    view.cladding, view.cladGap, view.fixing, view.railFix,
    vTimber, vModel, catalogue, vPlan, spec, colour, drawGate]);

  // The price as it stands, while the questions are still being answered
  // (Kyle, 28/12/2026): what hasn't been picked yet is the plainest choice.
  const live = useMemo(() => planFor(view, { spec, products, catalogue }),
    [view, spec, products, catalogue]);
  const [comparing, setComparing] = useState(false);
  const [photo, setPhoto] = useState(false);
  const compared = useMemo(() => (comparing && runs.length
    ? compareOptions(answers, { spec, products, catalogue }) : []),
  [comparing, runs.length, answers, spec, products, catalogue]);
  function choose(option) {
    // The option's own picks over the measurements, height and gateways
    // already answered; anything the other style asked is dropped.
    setMade(null);
    setAnswers(a => {
      const keep = ['measure', 'runs', 'height', 'gates', 'gateWidth', 'gateAt', 'demolish', 'oldFence', 'dispose'];
      const next = {};
      for (const k of keep) if (a[k] !== undefined) next[k] = a[k];
      Object.assign(next, option.answers);
      if (option.heightMm) next.height = option.heightMm;
      return next;
    });
    setComparing(false);
  }
  const drawingSvg = useMemo(() => (drawPicks
    ? fenceDrawingSvg(drawPicks, { dwgNo: drawingNumber(drawPicks), logo, company: 'Dekker Group' }) : null),
  [drawPicks, logo]);

  // Demolition, a skip bin and painting: each its own line (Kyle, 27/12/2026).
  const extras = useMemo(() => {
    if (!plan) return [];
    const out = [];
    const old = answers.demolish && answers.oldFence ? oldFence(answers.oldFence) : null;
    if (old) {
      const d = demolitionLine({ old, spec, products });
      out.push({ ...d, key: 'demolish', name: `Demolish the existing fence — ${old.metres}m` });
      if (answers.dispose) {
        const b = disposalLine({ old, spec, products });
        if (b) out.push({ ...b, key: 'dispose', name: `Disposal — ${b.count > 1 ? `${b.count} × ` : ''}${b.name}` });
      }
    }
    if (isTimber && Number(answers.paint) > 0) {
      const p = paintingLine({ plan, sides: Number(answers.paint), spec, products });
      if (p && answers.colour && answers.colour !== 'Natural') {
        p.wording = { ...p.wording, inclusions: [...p.wording.inclusions, `Colour: ${answers.colour} stain`] };
      }
      if (p) out.push({ ...p, key: 'paint', name: `Painting or staining — ${p.m2}m²${answers.colour && answers.colour !== 'Natural' ? ` (${answers.colour})` : ''}` });
    }
    return out;
  }, [plan, isTimber, spec, products, answers.demolish, answers.oldFence, answers.dispose, answers.paint, answers.colour]);

  // The gates picked, each priced from its own kit.
  const gates = useMemo(() => {
    if (!plan) return [];
    const options = gatesFor(spec, plan.heightMm);
    return (answers.gatePicks || []).map((pick, i) => {
      const gate = pick?.gateId ? options.find(g => g.id === pick.gateId) : null;
      if (!gate) return null;
      const widthMm = gate.widthMm || plan.openingWidthMm || null;
      const priced = priceGate({ gate, spec, products });
      return { i, gate, pick, widthMm, priced, name: gateName(gate, widthMm) };
    }).filter(Boolean);
  }, [plan, spec, products, answers.gatePicks]);
  const fenceMedia = useMemo(() => {
    const list = isTimber ? spec.heights : (spec.styles[answers.style]?.heights || []);
    const h = list.find(x => x.mm === Number(answers.height));
    // Battens and slats have their own install photos (Kyle, 30/12/2026).
    if (isTimber && answers.cladding === 'batten') return h?.battenMediaProductId || null;
    if (isTimber && answers.cladding === 'slat') return h?.slatMediaProductId || null;
    return h?.mediaProductId || null;
  }, [spec, isTimber, answers.style, answers.height, answers.cladding]);

  useEffect(() => { onQuantityChange?.(plan ? plan.fenceMetres : 0); }, [plan, onQuantityChange]);

  // What the hours come to, kept apart from the materials because a proposal
  // wants them as their own lines with their own cost against them.
  const labour = useMemo(() => {
    if (!plan) return [];
    // Timber: posts, rails and cladding each at their own rate (Kyle, 30/12/2026).
    if (isTimber) return timberLabour({ plan, spec });
    const l = spec.styles[answers.style]?.labour || {};
    return [
      { label: 'Install the fence', quantity: plan.fenceMetres,
        charge: Math.round((l.perMetre || 0) * 100), cost: Math.round((l.costPerMetre || 0) * 100) },
      { label: 'Dig and concrete the posts', quantity: plan.posts,
        charge: Math.round((l.perPost || 0) * 100), cost: Math.round((l.costPerPost || 0) * 100) },
    ].filter(x => x.quantity > 0 && x.charge > 0);
  }, [plan, spec, isTimber, answers.style]);

  // ── Onto the job ──────────────────────────────────────────────────────────
  const styleName = isTimber ? `${(CLADDING_WORDS[answers.cladding] || 'paling').replace(/^./, c => c.toUpperCase())} fence` : `${spec.styles[answers.style]?.label || 'Fence'} fence`;
  // The fence's own name where it has one (Kyle, 28/12/2026): "Alternating
  // timber paling fence - 1800 high - 100x50 top cap — 20m".
  const name = plan
    ? (plan.title ? `${plan.title} — ${plan.fenceMetres}m` : `${styleName} — ${plan.fenceMetres}m at ${(plan.heightMm / 1000).toFixed(1)}m`)
    : styleName;
  // An extra with no rate set in Presenter Setup is left off rather than put
  // on the quote at nothing; the result says so.
  const pricedExtras = extras.filter(x => !x.unpriced);
  const unpricedExtras = extras.filter(x => x.unpriced);

  // asQuote false stops at the proposal, so a job being priced scope by scope
  // ends up with one quote rather than one per calculator run. another: add
  // it and clear the calculator for the next item, on the same quote.
  // Cleared for the next item, which goes on the same quote as its own line.
  function startAgain() {
    setAnswers({}); setPoints([]); setFromDrawing('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function raiseQuote(asQuote, another = false) {
    if (!total || !jobId) return;
    // An option still being tried would put the wrong drawing on the quote.
    if (trying) { setErr('An option above is being tried on: press Use this, or tap the one picked to put it back.'); return; }
    setBusy(another ? 'another' : asQuote ? 'quote' : 'proposal'); setErr('');
    // The drawing as the quote line's technical drawing. A browser that can't
    // draw it still gets the quote, just without the drawing.
    const drawing = drawingSvg ? await svgToPng(drawingSvg).catch(() => null) : null;
    const wording = isTimber
      ? quoteWording({ plan, lines: total.lines, gatesPicked: gates.length, spec })
      : styleWording({ plan, lines: total.lines, gatesPicked: gates.length, spec });
    // The powder coat picked for a fence built off its parts.
    // Where each gateway goes, as dropped on the run (Kyle, 28/12/2026).
    const at = gatePositions(answers.gateAt, Number(answers.gates) || 0, runs, Number(answers.gateWidth) || 0);
    if (at.length) {
      wording.inclusions = [...(wording.inclusions || []), ...at.map((g, i) =>
        `Gateway ${i + 1}: ${g.atM.toFixed(1)}m along ${runs.length > 1 ? `run ${g.run + 1}` : 'the fence'}`)];
    }
    if (!isTimber && !usingModel && colour) {
      wording.inclusions = [...(wording.inclusions || []), `Colour: ${colour.name} powder coat`];
    }
    // One list of inclusions and one of exclusions after the last line,
    // rather than both under every line (Kyle, 28/12/2026).
    const worded = combineWording([
      { wording },
      ...gates.map(g => ({
        label: gates.length > 1 ? `Gate ${g.i + 1}` : 'Gate',
        wording: gateWording({ gate: g.gate, pick: g.pick, widthMm: g.widthMm, heightMm: plan.heightMm, lines: g.priced.lines }),
      })),
      ...pricedExtras.map(x => ({ wording: x.wording })),
    ]);
    const opts = {
      drawing,
      jobId, name, lines: total.lines, labour,
      quoteWording: worded[0],
      mediaProductId: fenceMedia,
    };
    // Each gate is its own line on the same quote, after the fence.
    const gateOpts = gates.map((g, n) => ({
      jobId, name: g.name, lines: g.priced.lines, labour: g.priced.labour,
      quoteWording: worded[1 + n],
    })).concat(pricedExtras.map((x, n) => ({
      jobId, name: x.name, lines: x.lines || [], labour: x.labour || [], quoteWording: worded[1 + gates.length + n],
      mediaProductId: x.mediaProductId || null,
    })));
    try {
      if (!asQuote) {
        await quoteFromBom(api, { ...opts, asQuote: false });
        for (const o of gateOpts) await quoteFromBom(api, { ...o, asQuote: false });
        setMade({ kind: 'proposal', name });
        setBusy('');
        return;
      }
      let went = await addToQuote(api, quoteFromBom, opts,
        { targetRef: quoteTarget, ctx: quoteCtx, another: another || gateOpts.length > 0 });
      for (let n = 0; n < gateOpts.length; n++) {
        went = await addToQuote(api, quoteFromBom, gateOpts[n],
          { targetRef: quoteTarget, ctx: quoteCtx, another: another || n < gateOpts.length - 1 });
      }
      if (went === 'navigated') return;
      if (another) startAgain();
      setMade({ kind: 'added', name, another });
      setBusy('');
    } catch (e) {
      setErr(e.response?.data?.error
        || (asQuote ? 'Could not add this to a quote' : 'Could not save this as a proposal'));
      setBusy('');
    }
  }

  async function saveKit() {
    if (!total) return;
    setBusy('kit'); setErr('');
    try {
      const kit = await kitFromBom(api, {
        name, quoteDescription: describeBom(total.lines), lines: total.lines,
      });
      setMade({ kind: 'kit', name: kit.name });
    } catch (e) {
      setErr(e.response?.data?.error || e.message || 'Could not save this as a kit');
    } finally { setBusy(''); }
  }

  // What was answered, in the fence's own words. The card that shows it is
  // shared with the other calculators; what goes in it is this one's business.
  const readBack = plan ? [
    { label: 'Fence', value: `${plan.fenceMetres}m over ${plan.runCount} run${plan.runCount === 1 ? '' : 's'}` },
    ...(isTimber ? [
      { label: 'Build', value: plan.title },
      { label: 'Posts', value: `${plan.posts} ${plan.layout === 'alternating' ? '100x75' : '100x100'} at ${plan.postLengthMm}mm, ${plan.concreteBags} bags` },
      { label: 'Bays', value: `${plan.bays}, widest ${(plan.widestBayMm / 1000).toFixed(2)}m` },
      ...(plan.railsHigh > 0 ? [{ label: 'Rails', value: `${plan.rails} lengths, ${plan.railsHigh} high, ${plan.railFix === 'between' ? 'cut between the posts' : 'on the face of the posts'} (${plan.railLm}m)` }] : []),
      ...(plan.cladding === 'batten' ? [{ label: 'Battens', value: `${plan.battens}, ${plan.gapMm}mm gaps, ${FIXING_WORDS[plan.fixing]}` }]
        : plan.cladding === 'slat' ? [{ label: 'Slats', value: `${plan.slatRows} rows, ${plan.slatLm}m in ${plan.slats} lengths, ${plan.gapMm}mm gaps, ${FIXING_WORDS[plan.fixing]}` }]
          : [{ label: 'Palings', value: `${plan.palings}, ${{ butted: 'butted', gap25: '25mm gaps', overlap: 'overlapped 50mm' }[plan.gap]}` }]),
      ...(plan.stainlessScrews > 0 ? [{ label: 'Stainless screws', value: String(plan.stainlessScrews) }] : []),
      ...(plan.screws > 0 ? [{ label: 'Skew screws', value: `${plan.screws} (2 each rail end)` }] : []),
    ] : usingModel ? [
      { label: 'Model', value: `${plan.model}${plan.finish && plan.finish !== 'Standard' ? `, ${plan.finish}` : ''}` },
      { label: 'Panels', value: `${plan.panels} at ${plan.panel.widthMm}mm` },
      { label: 'Posts', value: plan.postsIncluded ? `${plan.postsInFence}, in the box with the panels` : `${plan.posts}${plan.post ? `, ${plan.post.name}` : ', none on the Price List'}` },
    ] : [
      { label: 'Style', value: plan.styleLabel },
      { label: 'Posts', value: String(plan.posts) },
      { label: 'Bays', value: `${plan.bays} at up to ${(plan.panelWidthMm / 1000).toFixed(2)}m` },
    ]),
    ...(plan.openings > 0
      ? [{ label: 'Gateways', value: `${plan.openings} at ${(plan.openingWidthMm / 1000).toFixed(2)}m` }]
      : []),
    ...gates.map(g => ({
      label: `Gate ${g.i + 1}`,
      value: `${g.gate.model}, hinged ${g.pick.hinge}, opens ${g.pick.swing}: $${money(g.priced.incGst)} incl. GST, its own line`,
    })),
    ...extras.map(x => ({
      label: { demolish: 'Demolition', dispose: 'Disposal', paint: 'Painting' }[x.key],
      value: x.unpriced
        ? (publicConfig ? `${x.name}: priced at the pre-inspection` : `${x.name}: no rate set in Presenter Setup, so it is left off the quote`)
        : `${x.name}: $${money(Math.round(x.exGst * 1.15))} incl. GST, its own line`,
    })),
    ...gatePositions(answers.gateAt, Number(answers.gates) || 0, runs, Number(answers.gateWidth) || 0).map((g, i) => ({
      label: `Gateway ${i + 1}`, value: `${g.atM.toFixed(1)}m along ${runs.length > 1 ? `run ${g.run + 1}` : 'the fence'}`,
    })),
    ...(colour ? [{ label: 'Colour', value: colour.name }] : []),
    ...(fromDrawing ? [{ label: 'Measured from', value: fromDrawing }] : []),
  ] : [];
  // Everything going on: the fence, its gates and the extras.
  const grand = total
    ? total.incGst + gates.reduce((t, g) => t + (g.priced?.incGst || 0), 0)
      + pricedExtras.reduce((t, x) => t + Math.round(x.exGst * 1.15), 0)
    : null;

  if (loading) return <div className={styles.loading}>Loading the price list…</div>;

  return (
    <div className={styles.page}>
      {live && !hidePrices && (
        <div className={styles.livePrice} aria-live="polite" data-testid="live-price">
          <span className={styles.liveLabel}>{done ? 'Total' : 'So far'}</span>
          <strong>${money(done && grand != null ? grand : live.total.incGst)}</strong>
          <span className={styles.liveSub}>
            incl. GST · {done
              ? `${plan.fenceMetres}m${gates.length ? `, ${gates.length} gate${gates.length === 1 ? '' : 's'}` : ''}${pricedExtras.length ? ` and ${pricedExtras.length} extra${pricedExtras.length === 1 ? '' : 's'}` : ''}`
              : `${live.plan.fenceMetres}m of fence at ${(live.heightMm / 1000).toFixed(1)}m; updates as you pick`}
          </span>
        </div>
      )}
      <div style={{ '--aside-top': live && !hidePrices ? '56px' : '0px', height: '100%' }}>
      <StepFlow steps={steps} answers={answers} onAnswer={setAnswer}
        preview={id => DRAWN_STEPS.has(id)}
        onPreview={(id, value) => setTrying(id == null ? null : { id, value })}
        aside={drawingSvg && (
          <section aria-label="Technical drawing">
            <div className={styles.asideHead}>
              <div>
                <h3 style={{ margin: '0 0 2px', fontSize: 15 }}>{trying ? 'Trying this option' : 'Your fence'}</h3>
                <p style={{ margin: '0 0 8px', color: '#64748b', fontSize: 12 }}>
                  Drawn from what&rsquo;s picked. Tap an option to see it here first.
                </p>
              </div>
              <button type="button" className={styles.ghost} onClick={() => setPhoto(true)}>Fence on a photo</button>
            </div>
            <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawingSvg)}`}
              alt={drawPicks?.title || 'Fence technical drawing'} data-testid="side-drawing" className={styles.sideImg} />
            <p className={styles.asideFoot}>
              {publicConfig ? 'It comes with the estimate when you email it or book.' : 'It goes on the quote with the fence.'}
            </p>
          </section>
        )}>
        {publicConfig && PublicFinish && total && (
          <PublicFinish title={name} totalIncGst={hidePrices ? null : grand} rows={readBack}
            drawingSvg={drawingSvg} picks={{ ...answers, gatePicks: undefined }} siteAddress={siteAddress} />
        )}
        {(!publicConfig || (inHouse && jobId)) && (
        <CalcResult
          total={total} labour={labour} readBack={readBack} name={name}
          note={total && <>
            Goes on as one line at ${money(total.exGst)} + GST, with each product&rsquo;s
            Quote Description under it. The parts are still there to be ordered once the
            quote is accepted.
            {pricedExtras.length > 0 && <> {pricedExtras.map(x => x.name).join(', ')} {pricedExtras.length === 1 ? 'goes' : 'go'} on as {pricedExtras.length === 1 ? 'its own line' : 'their own lines'}.</>}
            {unpricedExtras.length > 0 && <> <strong>Not added:</strong> {unpricedExtras.map(x => x.name).join(', ')}: set the rate in Presenter Setup › Fence calculator.</>}
            {total.missing?.length > 0 && <> <strong>No product picked yet:</strong> {total.missing.join(', ')}.</>}
          </>}
          jobId={jobId} busy={busy} err={err} made={made}
          onQuote={() => raiseQuote(true)} onProposal={() => raiseQuote(false)} onKit={saveKit}
          onAnother={() => raiseQuote(true, true)}
          intoQuote={!!(quoteCtx.quoteId || quoteTarget.current)}
          onPickAll={onPick && (() => {
            for (const l of total.lines) {
              if (l.product && l.qty > 0) onPick({ ...l.product, quantity: l.qty });
            }
          })}
        />
        )}
      </StepFlow>
      </div>

      {drawingSvg && ((Number(answers.gates) > 0 && runs.length > 0 && Number(answers.gateWidth) > 0) || (done && total && !publicConfig)) && (
        <section className={styles.techDrawing} aria-label="Gates and sending">
          {Number(answers.gates) > 0 && runs.length > 0 && Number(answers.gateWidth) > 0 && (
            <GateRunView runs={runs} count={Number(answers.gates)} gateWidthM={Number(answers.gateWidth)}
              spacingMm={live?.plan?.panelWidthMm || spec.rules.maxSpacingMm}
              value={answers.gateAt} set={v => setAnswer('gateAt', v)} />
          )}
          {done && total && !publicConfig && (
            <EmailEstimate jobId={jobId} title={name} totalIncGst={grand} rows={readBack} drawingSvg={drawingSvg} />
          )}
        </section>
      )}

      {mapOpen && mapsKey && (
        <MapMeasure mapsKey={mapsKey} initialAddress={siteAddress} initialPlace={sitePlace} onCancel={() => setMapOpen(false)}
          onUse={(list, addr) => { setAnswer('runs', list); if (addr) setSiteAddress(addr); setMapOpen(false); }} />
      )}

      {photo && (
        <FencePhoto jobId={jobId} api={api} onClose={() => setPhoto(false)} look={{
          kind: answers.style || 'timber', colour: colour?.hex || null, cap: drawPicks?.cap || (isTimber ? answers.cap : null),
          gap: answers.gap, layout: answers.layout,
          bays: Math.max(2, Math.min(8, Math.round(((runs[0] || 8) * 1000) / ((live?.plan?.panelWidthMm) || spec.rules.maxSpacingMm)))),
          gateBay: Number(answers.gates) > 0 ? 1 : null,
        }} />
      )}

      {runs.length > 0 && (
        <section className={styles.compare} aria-label="Good, better, best">
          <div className={styles.compareHead}>
            <div>
              <h3 style={{ margin: 0, fontSize: 16 }}>Good, better, best</h3>
              <p style={{ margin: '2px 0 0', color: '#64748b', fontSize: 13 }}>
                Three fences on the same {runs.reduce((t, m) => t + m, 0).toFixed(1)}m, side by side. The fence only: gates and extras are on top.
              </p>
            </div>
            <button type="button" className={styles.ghost} onClick={() => setComparing(c => !c)}>
              {comparing ? 'Hide' : 'Compare'}
            </button>
          </div>
          {comparing && (
            <div className={styles.compareGrid}>
              {compared.map(o => (
                <CompareCard key={o.label} option={o} spec={spec} logo={logo} hidePrices={hidePrices}
                  current={o.answers.style === answers.style && (o.answers.model || null) === (answers.model || null)
                    && (o.answers.style !== 'timber' || ((o.answers.cap || 'none') === (answers.cap || 'none') && (answers.layout || 'standard') === 'standard'
                      && (o.answers.cladding || 'paling') === (answers.cladding || 'paling')))}
                  onChoose={() => choose(o)} />
              ))}
            </div>
          )}
        </section>
      )}

      {drawing && (
        <div className={styles.drawPane} role="dialog" aria-label="Draw the fence line">
          <RunPlanner
            points={pad.points}
            closed={pad.closed}
            onChange={pad.setActiveShape}
            shapes={pad.shapes}
            activeId={pad.activeId}
            onShapes={pad.setShapes}
            colour="#78350f"
            fill
            hint="Press and drag to pull out a run. Start on the end of a run to carry it on, or anywhere else for a separate length of fence. Type over any measurement to make it exact."
          />
          <div className={styles.drawBar}>
            <span className={styles.drawRead}>
              {padRuns.length
                ? `${padRuns.length} run${padRuns.length === 1 ? '' : 's'}${drawnShapes(pad.shapes).length > 1 ? ` in ${drawnShapes(pad.shapes).length} lines` : ''} · ${
                  padRuns.reduce((t, m) => t + m, 0).toFixed(2)}m`
                : 'Nothing drawn yet'}
            </span>
            <button type="button" className={styles.ghost} onClick={() => setDrawing(false)}>
              Cancel
            </button>
            <button type="button" className={styles.go}
              disabled={!padRuns.length}
              onClick={() => {
                setAnswer('runs', padRuns);
                setDrawing(false);
              }}>
              {drawnShapes(pad.shapes).length > 1 ? 'Use these lines' : 'Use this line'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The drawn answer: what is on the plan, and the way back to change it. */
function DrawnRuns({ value, onOpen, openLabel }) {
  const runs = value || [];
  return (
    <div className={styles.runsBlock}>
      {runs.length > 0 && (
        <ul className={styles.runList}>
          {runs.map((m, i) => (
            <li key={i}><span>Run {i + 1}</span><strong>{m.toFixed(2)}m</strong></li>
          ))}
          <li className={styles.runTotal}>
            <span>{runs.length} run{runs.length === 1 ? '' : 's'}</span>
            <strong>{runs.reduce((t, m) => t + m, 0).toFixed(2)}m</strong>
          </li>
        </ul>
      )}
      <div className={styles.runActions}>
        <button type="button" className={runs.length ? styles.ghost : styles.go} onClick={onOpen}>
          {runs.length ? (openLabel ? 'Measure it again' : 'Draw it again') : (openLabel || 'Open the plan')}
        </button>
      </div>
    </div>
  );
}

/** The typed answer: a length per run, added as they are needed. */
function TypedRuns({ value, set }) {
  // Held here until Next rather than reported on every keystroke. Answering a
  // question is what moves the form on, and a half-typed first run would send
  // it to the next question while somebody was still reaching for the second.
  const [runs, setRuns] = useState(() => (value && value.length ? value : [NEW_RUN_M]));
  const change = (i, text) => {
    const n = parseFloat(text);
    setRuns(cur => {
      const copy = [...cur];
      copy[i] = Number.isFinite(n) ? n : 0;
      return copy;
    });
  };
  const usable = runs.filter(m => m > 0);
  return (
    <div className={styles.runsBlock}>
      <div className={styles.typed}>
        {runs.map((m, i) => (
          <label key={i} className={styles.typedRow}>
            <span>Run {i + 1}</span>
            <input type="number" inputMode="decimal" min="0" step="0.1"
              value={m || ''} onChange={e => change(i, e.target.value)} />
            <em>m</em>
            {runs.length > 1 && (
              <button type="button" className={styles.drop} aria-label={`Remove run ${i + 1}`}
                onClick={() => setRuns(cur => cur.filter((_, n) => n !== i))}>✕</button>
            )}
          </label>
        ))}
      </div>
      <div className={styles.runActions}>
        <button type="button" className={styles.ghost}
          onClick={() => setRuns(cur => [...cur, NEW_RUN_M])}>+ Another run</button>
        {usable.length > 0 && (
          <button type="button" className={styles.go}
            onClick={() => set(usable)}>
            Next · {usable.reduce((t, m) => t + m, 0).toFixed(2)}m
          </button>
        )}
      </div>
    </div>
  );
}

const SIDE = [
  { value: 'left', label: 'Hinged left', sub: 'As seen from the street' },
  { value: 'right', label: 'Hinged right', sub: 'As seen from the street' },
];
const SWING = [
  { value: 'in', label: 'Opens in', sub: 'Into the property' },
  { value: 'out', label: 'Opens out', sub: 'Towards the street' },
];

/**
 * A gate for each gateway (Kyle, 26/12/2026), picked range › brand › model the
 * way a heat pump is, then its hinge side and swing. Held here until Next, like
 * the typed runs.
 */
// openingOnly: false for the gate calculator, where a gate is the point.
export function GatePicks({ count, options, value, set, products, spec, openingOnly = true }) {
  const [picks, setPicks] = useState(() => Array.from({ length: count }, (_, i) => (value && value[i]) || {}));
  const change = (i, patch) => setPicks(cur => cur.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const ready = picks.every(p => p.none || (p.gateId && p.hinge && p.swing));
  const chip = on => ({
    padding: '8px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 14, textAlign: 'left',
    border: on ? '2px solid #78350f' : '1px solid #cbd5e1', background: on ? '#fef3c7' : '#fff',
  });
  const ranges = [...new Set(options.map(g => g.range || 'Other'))];

  if (!options.length) {
    return (
      <div className={styles.runsBlock}>
        <p style={{ color: '#64748b' }}>No gates are set up {openingOnly ? 'for this height' : 'of this kind'} yet. Add them in Presenter Setup › Fence Calculator › Gates.{openingOnly ? ' For now the gateways go on as openings only.' : ''}</p>
        {openingOnly && <button type="button" className={styles.go} onClick={() => set(picks.map(() => ({ none: true })))}>Next</button>}
      </div>
    );
  }

  return (
    <div className={styles.runsBlock}>
      {picks.map((p, i) => {
        const inRange = options.filter(g => (g.range || 'Other') === p.range);
        const brands = [...new Set(inRange.map(g => g.brand || '—'))];
        const models = inRange.filter(g => (g.brand || '—') === p.brand);
        return (
          <div key={i} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, marginBottom: 12 }}>
            {count > 1 && <strong style={{ display: 'block', marginBottom: 8 }}>Gateway {i + 1}</strong>}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {ranges.map(r => (
                <button key={r} type="button" style={chip(p.range === r && !p.none)}
                  onClick={() => change(i, { none: false, range: r, brand: null, gateId: null })}>{r}</button>
              ))}
              {openingOnly && (
                <button type="button" style={chip(!!p.none)}
                  onClick={() => change(i, { none: true, range: null, brand: null, gateId: null })}>No gate (opening only)</button>
              )}
            </div>
            {p.range && !p.none && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {brands.map(b => (
                  <button key={b} type="button" style={chip(p.brand === b)}
                    onClick={() => change(i, { brand: b, gateId: null })}>{b}</button>
                ))}
              </div>
            )}
            {p.brand && !p.none && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {models.map(g => {
                  const priced = priceGate({ gate: g, spec, products });
                  return (
                    <button key={g.id} type="button" style={chip(p.gateId === g.id)} onClick={() => change(i, { gateId: g.id })}>
                      <strong>{g.model}</strong>
                      <span style={{ display: 'block', fontSize: 12, color: '#64748b' }}>
                        {g.widthMm ? `${(g.widthMm / 1000).toFixed(2)}m · ` : ''}
                        {priced.incGst > 0 ? `$${money(priced.incGst)} incl. GST` : 'No kit set up yet'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {p.gateId && !p.none && (
              <>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                  {SIDE.map(o => (
                    <button key={o.value} type="button" style={chip(p.hinge === o.value)} onClick={() => change(i, { hinge: o.value })}>
                      <strong>{o.label}</strong><span style={{ display: 'block', fontSize: 12, color: '#64748b' }}>{o.sub}</span>
                    </button>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                  {SWING.map(o => (
                    <button key={o.value} type="button" style={chip(p.swing === o.value)} onClick={() => change(i, { swing: o.value })}>
                      <strong>{o.label}</strong><span style={{ display: 'block', fontSize: 12, color: '#64748b' }}>{o.sub}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        );
      })}
      <div className={styles.runActions}>
        <button type="button" className={styles.go} disabled={!ready} onClick={() => set(picks)}>Next</button>
      </div>
    </div>
  );
}

/** A skip bin, for the disposal question. */
function BinGlyph() {
  return (
    <svg viewBox="0 0 120 96" role="img" aria-hidden="true">
      <rect x="6" y="6" width="108" height="84" rx="6" fill="#fff" stroke="#e2e8f0" strokeWidth="2" />
      <path d="M20 34 L100 34 L90 76 L30 76 Z" fill="#f59e0b" stroke="#b45309" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M38 34 L44 22 M60 34 L58 18 M80 34 L76 24" stroke="#78350f" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The old fence's size: metres or square metres, and its height, so either
 * gives the other. Starts at the new fence's length and height, which is
 * usually what comes out. Held here until Next, like the typed runs.
 */
function OldFenceSize({ value, set, lengthM, heightM }) {
  const [unit, setUnit] = useState(value?.unit || 'm');
  const [amount, setAmount] = useState(value?.amount ?? (lengthM ? Math.round(lengthM * 100) / 100 : ''));
  const [height, setHeight] = useState(value?.heightM ?? heightM);
  const old = oldFence({ amount, unit, heightM: height });
  const chip = on => ({
    padding: '8px 14px', borderRadius: 8, cursor: 'pointer', fontSize: 14,
    border: on ? '2px solid #78350f' : '1px solid #cbd5e1', background: on ? '#fef3c7' : '#fff',
  });
  return (
    <div className={styles.runsBlock}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
        <button type="button" style={chip(unit === 'm')} onClick={() => setUnit('m')}>Length (m)</button>
        <button type="button" style={chip(unit === 'm2')} onClick={() => setUnit('m2')}>Area (m²)</button>
      </div>
      <div className={styles.typed}>
        <label className={styles.typedRow}>
          <span>{unit === 'm2' ? 'Fence face' : 'Length'}</span>
          <input type="number" inputMode="decimal" min="0" step="0.1" aria-label={unit === 'm2' ? 'Old fence area' : 'Old fence length'}
            value={amount} onChange={e => setAmount(e.target.value)} />
          <em>{unit === 'm2' ? 'm²' : 'm'}</em>
        </label>
        <label className={styles.typedRow}>
          <span>Height</span>
          <input type="number" inputMode="decimal" min="0" step="0.1" aria-label="Old fence height"
            value={height} onChange={e => setHeight(e.target.value)} />
          <em>m</em>
        </label>
      </div>
      <div className={styles.runActions}>
        <button type="button" className={styles.go} disabled={!old}
          onClick={() => set({ amount: Number(amount), unit, heightM: Number(height) })}>
          {old ? `Next · ${old.metres}m, ${old.m2}m²` : 'Next'}
        </button>
      </div>
    </div>
  );
}

/** A drawing's shapes that have a line on them, each with its runs. */
function drawnFenceShapes(plan) {
  return shapesOf(plan).map((sh, i) => {
    const segs = planSegments(sh.points, sh.closed);
    return { id: sh.id, n: i + 1, closed: sh.closed, runs: segs.map(x => Math.round(x.metres * 100) / 100).filter(m => m > 0) };
  }).filter(sh => sh.runs.length > 0);
}

/**
 * A drawing already on the job (Kyle, 27/12/2026): the fence sketched in the
 * job's drawing tool. With several drawings, pick one; with several shapes
 * in it (the house, the fence...), pick the fence. Only drawings made in the
 * drawing tool carry their measurements; photos and PDFs aren't offered.
 */
function ExistingDrawing({ jobId, value, picked, onUse }) {
  const [list, setList] = useState(null);
  const [choice, setChoice] = useState(null);
  const [shapeId, setShapeId] = useState(null);
  useEffect(() => {
    let gone = false;
    api.get(`/jobs/${jobId}/attachments`)
      .then(r => { if (!gone) setList((r.data || []).filter(a => a.plan_json && drawnFenceShapes(a.plan_json).length)); })
      .catch(() => { if (!gone) setList([]); });
    return () => { gone = true; };
  }, [jobId]);
  // One drawing: it is the one.
  useEffect(() => { if (list && list.length === 1 && !choice) setChoice(list[0]); }, [list, choice]);

  const drawn = choice ? drawnFenceShapes(choice.plan_json) : [];
  // Every open line on the drawing, together (Kyle, 29/12/2026): drawn
  // freely, a fence is often several separate lines, and they're all fence.
  // A closed outline is a house or a deck, so it's left out unless picked.
  const open = drawn.filter(x => !x.closed);
  const shapes = open.length > 1
    ? [{ id: 'all', n: 0, all: true, closed: false, runs: open.flatMap(x => x.runs) }, ...drawn]
    : drawn;
  useEffect(() => {
    if (!choice) return;
    const sh = drawnFenceShapes(choice.plan_json);
    const lines = sh.filter(x => !x.closed);
    const pick = lines.length > 1 ? { id: 'all' } : sh.length === 1 ? sh[0] : (lines[0] || null);
    setShapeId(pick?.id || null);
  }, [choice]);
  const shape = shapes.find(x => x.id === shapeId);
  const title = a => String(a.filename || 'Drawing').replace(/\.svg$/i, '');
  const thumb = a => {
    try {
      const plan = a.plan_json;
      const act = activeIdOf(plan);
      return planToDataUrl({ ...plan, others: shapesOf(plan).filter(x => x.id !== act), title: title(a) });
    } catch { return null; }
  };

  if (list === null) return <div className={styles.runsBlock}><p style={{ color: '#64748b' }}>Looking for drawings on this job…</p></div>;
  if (!list.length) {
    return (
      <div className={styles.runsBlock}>
        <p style={{ color: '#64748b' }}>There are no drawings with measurements on this job yet. Draw the fence on the job (Pre-Install Forms › Drawing), or go back and enter or draw the measurements here.</p>
      </div>
    );
  }
  const card = on => ({
    border: on ? '2px solid #78350f' : '1px solid #cbd5e1', background: on ? '#fef3c7' : '#fff',
    borderRadius: 10, padding: 8, cursor: 'pointer', width: 180, textAlign: 'left',
  });
  return (
    <div className={styles.runsBlock}>
      {value && value.length > 0 && picked && (
        <p style={{ marginTop: 0 }}>Using <strong>{picked}</strong>: {value.length} run{value.length === 1 ? '' : 's'}, {value.reduce((t, m) => t + m, 0).toFixed(2)}m.</p>
      )}
      {list.length > 1 && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          {list.map(a => {
            const src = thumb(a);
            return (
              <button key={a.id} type="button" style={card(choice?.id === a.id)} onClick={() => setChoice(a)}>
                {src && <img src={src} alt="" style={{ width: '100%', height: 110, objectFit: 'contain', background: '#f8fafc', borderRadius: 6 }} />}
                <strong style={{ display: 'block', marginTop: 6, fontSize: 14 }}>{title(a)}</strong>
                <span style={{ fontSize: 12, color: '#64748b' }}>{new Date(a.created_at).toLocaleDateString('en-NZ')}</span>
              </button>
            );
          })}
        </div>
      )}
      {choice && list.length === 1 && (
        <p style={{ marginTop: 0 }}><strong>{title(choice)}</strong></p>
      )}
      {choice && shapes.length > 1 && (
        <>
          <p style={{ margin: '4px 0 8px', color: '#475569' }}>This drawing has more than one line on it. All the lines together, or just one?</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            {shapes.map(x => (
              <button key={x.id} type="button" style={{ ...card(shapeId === x.id), width: 'auto' }} onClick={() => setShapeId(x.id)}>
                <strong>{x.all ? `All ${open.length} lines` : `Line ${x.n}`}</strong>
                <span style={{ display: 'block', fontSize: 12, color: '#64748b' }}>
                  {x.runs.length} run{x.runs.length === 1 ? '' : 's'} · {x.runs.reduce((t, m) => t + m, 0).toFixed(2)}m{x.closed ? ' · closed outline' : ''}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      {shape && (
        <ul className={styles.runList}>
          {shape.runs.map((m, i) => <li key={i}><span>Run {i + 1}</span><strong>{m.toFixed(2)}m</strong></li>)}
          <li className={styles.runTotal}>
            <span>{shape.runs.length} run{shape.runs.length === 1 ? '' : 's'}</span>
            <strong>{shape.runs.reduce((t, m) => t + m, 0).toFixed(2)}m</strong>
          </li>
        </ul>
      )}
      <div className={styles.runActions}>
        <button type="button" className={styles.go} disabled={!shape}
          onClick={() => onUse(shape.runs, shape.all ? `${title(choice)}, all ${open.length} lines` : shapes.length > 1 ? `${title(choice)}, line ${shape.n}` : title(choice))}>
          Use this drawing
        </button>
      </div>
    </div>
  );
}

/**
 * The Urban Group model (Kyle, 28/12/2026): every range on the Price List, in
 * a dropdown, or the style's own parts from Presenter Setup.
 */
function ModelPick({ models, value, set, partsLabel }) {
  const picked = models.find(m => m.range === value);
  return (
    <div className={styles.runsBlock}>
      <select value={value || ''} onChange={e => set(e.target.value || null)} aria-label="Model"
        style={{ width: '100%', maxWidth: 460, padding: '12px 14px', fontSize: 16, borderRadius: 10, border: '1px solid #cbd5e1' }}>
        <option value="">Pick a model…</option>
        <optgroup label="Urban Group">
          {models.map(m => (
            <option key={m.range} value={m.range}>{m.range} ({m.sub}, {m.heights.join(' / ')} high)</option>
          ))}
        </optgroup>
        <option value="parts">{partsLabel}</option>
      </select>
      {picked && (
        <p style={{ margin: '10px 0 0', color: '#475569', fontSize: 14 }}>
          {picked.panels.length} panel{picked.panels.length === 1 ? '' : 's'} on the Price List
          {picked.finishes.length > 1 ? `, in ${picked.finishes.join(', ')}` : ''}.
        </p>
      )}
    </div>
  );
}

/** Palings from above: butted, gapped or overlapped. */
function GapGlyph({ gap }) {
  const W = 120;
  const pw = 16;
  const step = gap === 'gap25' ? 19 : gap === 'overlap' ? 11 : 16;
  const rects = [];
  for (let i = 0, x = 6; x + pw <= W - 4; i++, x += step) {
    const y = gap === 'overlap' && i % 2 ? 40 : 46;
    rects.push(<rect key={i} x={x} y={y} width={pw} height={6} fill="#f5e6cc" stroke="#78350f" strokeWidth="1" />);
  }
  return (
    <svg viewBox={`0 0 ${W} 96`} width="100%" height="100%" aria-hidden="true">
      <rect x="4" y="54" width={W - 8} height="8" fill="#e7d3ae" stroke="#78350f" strokeWidth="1" />
      {rects}
      <text x={W / 2} y="84" textAnchor="middle" fontSize="9" fill="#64748b">from above</text>
    </svg>
  );
}

/** Battens standing up on the rails, or slats laid across the posts, at a gap. */
function CladGlyph({ kind = 'batten', gapMm = 25 }) {
  const W = 120;
  const rects = [];
  if (kind === 'slat') {
    const h = 9; const step = h + Math.max(1, gapMm / 10);
    for (let y = 18, i = 0; y + h <= 86; y += step, i++) rects.push(<rect key={i} x="6" y={y} width={W - 12} height={h} fill="#f5e6cc" stroke="#78350f" strokeWidth="0.8" />);
    return (
      <svg viewBox={`0 0 ${W} 96`} width="100%" height="100%" aria-hidden="true">
        {[8, 60, 112].map(x => <rect key={x} x={x - 3} y="14" width="6" height="74" fill="#e7d3ae" stroke="#a8a29e" strokeWidth="0.6" />)}
        {rects}
        <line x1="2" y1="88" x2="118" y2="88" stroke="#334155" strokeWidth="1.5" />
      </svg>
    );
  }
  const w = 8; const step = w + Math.max(1, gapMm / 6);
  for (let x = 6, i = 0; x + w <= W - 4; x += step, i++) rects.push(<rect key={i} x={x} y="16" width={w} height="70" fill="#f5e6cc" stroke="#78350f" strokeWidth="0.8" />);
  return (
    <svg viewBox={`0 0 ${W} 96`} width="100%" height="100%" aria-hidden="true">
      {[30, 70].map(y => <rect key={y} x="4" y={y} width={W - 8} height="7" fill="#e7d3ae" stroke="#a8a29e" strokeWidth="0.6" />)}
      {rects}
      <line x1="2" y1="86" x2="118" y2="86" stroke="#334155" strokeWidth="1.5" />
    </svg>
  );
}

/** Rails from above: one long length over the posts' face, or cut in between them. */
function RailGlyph({ between }) {
  return (
    <svg viewBox="0 0 120 96" width="100%" height="100%" aria-hidden="true">
      {[10, 60, 110].map(x => <rect key={x} x={x - 6} y="40" width="12" height="12" fill="#e7d3ae" stroke="#78350f" strokeWidth="1" />)}
      {between
        ? [[16, 54], [66, 104]].map(([a, b]) => <rect key={a} x={a} y="40" width={b - a} height="6" fill="#f5e6cc" stroke="#78350f" strokeWidth="1" />)
        : <rect x="4" y="52" width="112" height="6" fill="#f5e6cc" stroke="#78350f" strokeWidth="1" />}
      <text x="60" y="80" textAnchor="middle" fontSize="9" fill="#64748b">from above</text>
    </svg>
  );
}

/** An alternating fence: bays swapping sides, under a cap. */
function AltGlyph() {
  const bays = [0, 1, 2];
  return (
    <svg viewBox="0 0 120 96" width="100%" height="100%" aria-hidden="true">
      <rect x="4" y="16" width="112" height="6" fill="#e7d3ae" stroke="#78350f" strokeWidth="1" />
      {bays.map(b => (
        <g key={b}>
          {Array.from({ length: 6 }, (_, i) => (
            <rect key={i} x={6 + b * 36 + i * 6} y="22" width="6" height="64"
              fill={b % 2 ? '#fbf5ea' : '#f5e6cc'} stroke={b % 2 ? '#a8a29e' : '#78350f'} strokeWidth="0.8" />
          ))}
        </g>
      ))}
      <line x1="2" y1="86" x2="118" y2="86" stroke="#334155" strokeWidth="1.5" />
    </svg>
  );
}

/** A colour as a round swatch; none is natural timber. */
function Swatch({ hex }) {
  return (
    <svg viewBox="0 0 60 60" width="60" height="60" aria-hidden="true">
      <circle cx="30" cy="30" r="26" fill={hex || '#f5e6cc'} stroke="#94a3b8" strokeWidth="1.5" />
      {!hex && <path d="M16 30 Q30 18 44 30 Q30 42 16 30Z" fill="none" stroke="#b08a5a" strokeWidth="1.5" />}
    </svg>
  );
}

/**
 * Where each gateway is: as dropped on the run, else spread along the first
 * run. [{ run, atM }] with atM the gateway's left end, metres from the start.
 */
export function gatePositions(value, count, runs, widthM) {
  if (!(count > 0) || !runs.length || !(widthM > 0)) return [];
  const list = Array.isArray(value) ? value : [];
  return Array.from({ length: count }, (_, i) => {
    const v = list[i];
    const run = v && runs[v.run] ? v.run : 0;
    const len = runs[run];
    const fallback = (len * (i + 1)) / (count + 1) - widthM / 2;
    const at = v && Number.isFinite(Number(v.atM)) && runs[v.run] ? Number(v.atM) : fallback;
    return { run, atM: Math.max(0, Math.min(Math.max(0, len - widthM), Math.round(at * 10) / 10)) };
  });
}

/**
 * The gate builder (Kyle, 28/12/2026): each run as a strip with its posts;
 * tap a run to drop the gateway picked there.
 */
function GateRunView({ runs, count, gateWidthM, spacingMm, value, set }) {
  const [sel, setSel] = useState(0);
  const at = gatePositions(value, count, runs, gateWidthM);
  const longest = Math.max(...runs);
  const W = 760; const L = 24; const usable = W - L * 2;
  const scale = usable / Math.max(longest, gateWidthM + 0.5);
  const drop = (run, e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const xm = ((e.clientX - box.left) * (W / box.width) - L) / scale;
    const next = at.map(g => ({ ...g }));
    next[sel] = { run, atM: Math.max(0, Math.min(runs[run] - gateWidthM, xm - gateWidthM / 2)) };
    set(gatePositions(next, count, runs, gateWidthM));
  };
  return (
    <div className={styles.gateRuns}>
      <div className={styles.gateRunsHead}>
        <strong>Where the gate{count > 1 ? 's go' : ' goes'}</strong>
        <span>Pick a gateway, then tap the run where it goes.</span>
        <span className={styles.gatePickRow}>
          {at.map((g, i) => (
            <button key={i} type="button" aria-pressed={sel === i}
              className={sel === i ? styles.gateChipOn : styles.gateChip} onClick={() => setSel(i)}>
              Gateway {i + 1}
            </button>
          ))}
        </span>
      </div>
      {runs.map((len, r) => {
        const posts = [];
        const bays = Math.max(1, Math.ceil((len * 1000) / spacingMm));
        for (let b = 0; b <= bays; b++) posts.push((len * b) / bays);
        return (
          <svg key={r} viewBox={`0 0 ${W} 64`} className={styles.gateRunSvg} role="button"
            aria-label={`Run ${r + 1}, ${len}m: tap to put gateway ${sel + 1} here`}
            onClick={e => drop(r, e)}>
            <text x={L} y={13} fontSize="11" fill="#64748b">Run {r + 1} · {len}m</text>
            <rect x={L} y={22} width={len * scale} height={26} fill="#f5e6cc" stroke="#94a3b8" />
            {posts.map((x, i) => <rect key={i} x={L + x * scale - 2} y={18} width={4} height={34} fill="#78350f" />)}
            {at.map((g, i) => g.run === r && (
              <g key={i}>
                <rect x={L + g.atM * scale} y={20} width={gateWidthM * scale} height={30}
                  fill={i === sel ? '#fde68a' : '#fef3c7'} stroke="#b45309" strokeWidth="2" />
                <text x={L + (g.atM + gateWidthM / 2) * scale} y={39} fontSize="11" textAnchor="middle" fill="#78350f">G{i + 1}</text>
                <text x={L + (g.atM + gateWidthM / 2) * scale} y={62} fontSize="10" textAnchor="middle" fill="#64748b">{g.atM.toFixed(1)}m</text>
              </g>
            ))}
          </svg>
        );
      })}
    </div>
  );
}

/** One of good, better, best: a picture of it, the price, and pick it. */
function CompareCard({ option, spec, logo, current, onChoose, hidePrices }) {
  const svg = useMemo(() => {
    if (!option.plan) return null;
    const a = option.answers;
    const picks = a.style === 'timber'
      ? { kind: 'timber', spec, heightMm: option.heightMm, cap: a.cap, layout: a.layout, gap: a.gap }
      : { kind: a.style, spec, heightMm: option.heightMm, panelWidthMm: option.plan.panel?.widthMm || option.plan.panelWidthMm,
        postMm: option.plan.post?.sectionMm || null, model: option.plan.model || null, finish: option.plan.finish || null,
        colour: finishColour(option.plan.finish), title: option.plan.title || null };
    return fenceDrawingSvg(picks, { elevationOnly: true, logo });
  }, [option, spec, logo]);
  return (
    <div className={current ? styles.compareCardOn : styles.compareCard}>
      <span className={styles.compareTier}>{option.label}</span>
      <strong className={styles.compareName}>{option.name}</strong>
      {svg
        ? <img alt={option.name} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} className={styles.compareImg} />
        : <div className={styles.compareImg} />}
      {option.total
        ? <>
          {!hidePrices && <span className={styles.comparePrice}>${money(option.total.incGst)}</span>}
          <span className={styles.compareSub}>incl. GST, {option.plan.fenceMetres}m at {(option.heightMm / 1000).toFixed(1)}m</span>
          {option.total.missing?.length > 0 && !hidePrices && <span className={styles.compareSub}>No product picked yet for {option.total.missing.join(', ')}</span>}
        </>
        : <span className={styles.compareSub}>Not set up in Presenter Setup yet.</span>}
      <button type="button" className={styles.go} disabled={!option.total || current} onClick={onChoose}>
        {current ? 'Picked' : 'Choose this'}
      </button>
    </div>
  );
}

/**
 * "Send to my email" (Kyle, 28/12/2026): the drawing and the price to the
 * customer on the spot, from the app's own email.
 */
function EmailEstimate({ jobId, title, totalIncGst, rows, drawingSvg }) {
  const [to, setTo] = useState('');
  const [name, setName] = useState('');
  const [state, setState] = useState('');
  useEffect(() => {
    if (!jobId) return;
    let live = true;
    api.get(`/jobs/${jobId}`).then(({ data }) => {
      if (!live) return;
      setTo(t => t || data?.customer_email || '');
      setName(n => n || data?.customer_name || '');
    }).catch(() => {});
    return () => { live = false; };
  }, [jobId]);
  async function send() {
    setState('sending');
    try {
      const drawing = drawingSvg ? await svgToPng(drawingSvg, 1600).catch(() => null) : null;
      await api.post('/fence-calculator/email', {
        to: to.trim(), name, jobId,
        estimate: { title, totalIncGst, rows: rows.map(r => ({ label: r.label, value: String(r.value) })) },
        drawing,
      });
      setState('sent');
    } catch (e) {
      setState(e.response?.data?.error || 'Could not send it');
    }
  }
  return (
    <div className={styles.gateRuns} data-testid="email-estimate">
      <div className={styles.gateRunsHead}>
        <strong>Send it to the customer</strong>
        <span>The drawing and the price, by email, now.</span>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input type="email" value={to} onChange={e => { setTo(e.target.value); setState(''); }} placeholder="customer@example.com"
          aria-label="Customer's email" style={{ flex: '1 1 240px', padding: '10px 12px', fontSize: 15, border: '1.5px solid #cbd5e1', borderRadius: 9 }} />
        <button type="button" className={styles.go} disabled={!to.trim() || state === 'sending'} onClick={send}>
          {state === 'sending' ? 'Sending…' : 'Email it'}
        </button>
      </div>
      {state === 'sent' && <p style={{ margin: '8px 0 0', color: '#15803d', fontSize: 13 }}>Sent to {to}.</p>}
      {state && state !== 'sent' && state !== 'sending' && <p style={{ margin: '8px 0 0', color: '#b91c1c', fontSize: 13 }}>{state}</p>}
    </div>
  );
}
