import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { usePresenterQuote, addToQuote } from './presenterQuote';
import api from '../../lib/api';
import StepFlow, { visibleSteps, reachedThrough } from '../../components/calc/StepFlow';
import CalcResult from '../../components/calc/CalcResult';
import { quoteFromBom, kitFromBom, describeBom } from '../../components/calc/bomToQuote';
import {
  brandList, seriesList, recommend, variantLabel, priceProductFor,
  selectionForProduct, DEFAULT_SELECTION, heatLoadKw, INSULATION, HEATPUMP_MODELS,
} from './heatpumpSizing';
import { takeOff, priceUp, labourLines, readSpec, quoteWording } from './heatpumpInstall';
import ProductImage from '../../components/products/ProductImage';
import BrochureView from '../../components/products/BrochureView';
import { BrandMark, RangeShot } from './heatpumpShowcase';
import {
  RoomGlyph, MountGlyph, InsulationGlyph, UnitGlyph, SpanGlyph, DrainGlyph, CornerGlyph,
} from './heatpumpArt';
import HeatpumpSystemWizard from './HeatpumpSystemWizard';
import { SYSTEM_KINDS } from './heatpumpSystems';
import styles from './HeatpumpWizard.module.css';

// Quoting a single-room heat pump, one question at a time.
//
// The sizing is the same arithmetic the Heat Pump Sizing calculator has always
// done — heatpumpSizing.js, shared by both so neither can drift — and what
// comes out the other end is a bill of materials for the install, not just a
// model number. A customer who has been told "a 3.2kW will do it" still has no
// idea what the job costs, and the person in front of them was pricing the
// pipe, the trunking and the bracket from memory.
//
// What goes on an install is not in here. The parts, how many of each, and
// which Price List item they are all come from Presenter Setup.

// What a brand or a range covers, in kW, so the choice can be drawn against
// the room rather than as four identical empty boxes.
function spanOf(models) {
  if (!models.length) return null;
  return {
    minKw: Math.min(...models.map(m => m.kwMin)),
    maxKw: Math.max(...models.map(m => m.kwMax)),
  };
}
const EVERYTHING = spanOf(HEATPUMP_MODELS);

const CEILINGS = [
  { value: 2.4, label: '2.4m', sub: 'Standard' },
  { value: 2.55, label: '2.55m', sub: 'A little over standard' },
  { value: 2.7, label: '2.7m', sub: 'High stud' },
];
// Anything else — a raked ceiling, an old villa, a converted garage — gets
// measured rather than rounded to the nearest card.
const CEILING_OTHER = 'other';

export default function HeatpumpWizard({ jobId, product, onPick, onQuantityChange }) {
  const [spec, setSpec] = useState(() => readSpec(null));
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);

  const [answers, setAnswers] = useState({});
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [made, setMade] = useState(null);
  // The quote this calculator adds to: the one the presenter was opened from,
  // else the one its first item raised. Each item is its own line on it.
  const quoteCtx = usePresenterQuote();
  const quoteTarget = useRef(null);
  // The brochure of whichever unit somebody asked to see.
  const [brochure, setBrochure] = useState(null);
  // Single room (a highwall), whole-home ducted or multi-split (Kyle, 2/1/2027).
  const [system, setSystem] = useState('highwall');

  useEffect(() => {
    Promise.all([
      api.get('/settings/heatpump-install').then(r => r.data).catch(() => ({})),
      api.get('/products').then(r => r.data).catch(() => []),
    ]).then(([stored, list]) => {
      setSpec(readSpec(stored));
      setProducts(list);
    }).finally(() => setLoading(false));
  }, []);

  // Opens on the range of the price-list product this presenter tile is linked
  // to — a Mitsubishi AP Smart opens on AP Smart — the way the sizing
  // calculator already does.
  const linked = selectionForProduct(product?.price_list_product) || DEFAULT_SELECTION;

  const setAnswer = useCallback((id, value) => {
    setMade(null);
    setAnswers(a => {
      const next = { ...a, [id]: value };
      // A different range has different sizes in it, so the unit chosen out of
      // the old one is not a unit any more.
      if (id === 'brand' && a.brand !== value) { delete next.series; delete next.unit; }
      if (id === 'series' && a.series !== value) delete next.unit;
      // Back to back has no run to measure. Left behind, the old length comes
      // back the next time somebody says it is not back to back, as a number
      // nobody chose.
      if (id === 'runKind' && value === 'backToBack') delete next.pipeRun;
      // No corners means there is no count to remember. Left behind it comes
      // back the next time there are some, as a number nobody chose.
      if (id === 'corners' && !value) delete next.cornerCount;
      if (id === 'ceiling' && value !== CEILING_OTHER) delete next.ceilingOther;
      return next;
    });
  }, []);

  // ── What the room needs ───────────────────────────────────────────────────
  const brand = answers.brand || linked.brand;
  // A brand with one range has nothing to ask, so the range question is never
  // shown and the only one there is stands as the answer. Asking a question
  // with a single card on it wastes a screen and reads as a mistake.
  const series = answers.series || seriesList(brand)[0] || linked.series;
  const ceilingM = answers.ceiling === CEILING_OTHER
    ? Number(answers.ceilingOther) || 0
    : Number(answers.ceiling) || 0;
  const kwValue = heatLoadKw({
    m2: answers.m2,
    ceilingHeightM: ceilingM,
    insulation: answers.insulation,
  });

  const { size, overCapacity, seriesMaxKw, alternatives } = recommend(brand, series, kwValue);
  // Wrapped because the chosen model is looked up out of it in a memo, and a
  // fresh [] every render would re-run that memo every render.
  const variants = useMemo(() => size?.variants || [], [size]);

  // ── The questions ─────────────────────────────────────────────────────────
  const steps = useMemo(() => [
    {
      id: 'm2',
      question: 'How big is the room?',
      hint: 'Floor area. Give the two sides and it works it out, or type the area straight in.',
      kind: 'custom',
      render: ({ value, set }) => <RoomSize value={value} set={set} />,
    },
    {
      id: 'ceiling',
      question: 'How high is the ceiling?',
      hint: 'It is the volume that decides the load, so a high stud needs a bigger unit for the same floor.',
      kind: 'choice',
      options: [
        ...CEILINGS.map(c => ({
          value: c.value, label: c.label, sub: c.sub,
          node: <RoomGlyph heightM={c.value} />,
        })),
        {
          value: CEILING_OTHER,
          label: 'Other',
          sub: 'Measure it and type it in',
          node: <RoomGlyph heightM={3.2} />,
        },
      ],
    },
    {
      id: 'ceilingOther',
      // Only where none of the three fitted. Nobody who picked 2.4m is asked
      // to confirm it is 2.4m.
      when: a => a.ceiling === CEILING_OTHER,
      question: 'How high is it?',
      hint: 'Floor to ceiling. On a raked ceiling, take the average of the low end and the high.',
      kind: 'number',
      unit: 'm',
      min: 1.8,
      max: 6,
      step: 0.05,
      placeholder: '',
    },
    {
      id: 'insulation',
      question: 'How well does the room hold its heat?',
      hint: 'A draughty single-glazed room needs about a fifth more than a well insulated one.',
      kind: 'choice',
      options: INSULATION.map(i => ({
        value: i.value, label: i.label, sub: i.sub,
        node: <InsulationGlyph kind={i.value} />,
      })),
    },
    {
      id: 'brand',
      question: 'Which brand?',
      hint: 'What the customer is choosing between. It decides which units the sizing can land on.',
      kind: 'choice',
      options: brandList().map(b => {
        const span = spanOf(HEATPUMP_MODELS.filter(m => m.brand === b));
        return {
          value: b,
          label: b,
          sub: span ? `${span.minKw.toFixed(1)} – ${span.maxKw.toFixed(1)} kW across its ranges` : '',
          artTall: true,
          // The logo is what the customer recognises; the kW bar under it is
          // what decides whether the brand can do this room at all.
          node: (
            <span className={styles.brandCard}>
              <BrandMark brand={b} assetId={spec.brandLogos?.[b]} />
              {span && (
                <SpanGlyph minKw={span.minKw} maxKw={span.maxKw} needKw={kwValue}
                  floorKw={EVERYTHING.minKw} ceilKw={EVERYTHING.maxKw} compact />
              )}
            </span>
          ),
        };
      }),
    },
    {
      id: 'series',
      when: a => seriesList(a.brand || linked.brand).length > 1,
      question: 'Which range?',
      hint: 'The series within that brand.',
      kind: 'choice',
      options: seriesList(brand).map(s => {
        const inRange = HEATPUMP_MODELS.filter(m => m.brand === brand && m.series === s);
        const span = spanOf(inRange);
        return {
          value: s,
          label: s,
          sub: span ? `${span.minKw.toFixed(1)} – ${span.maxKw.toFixed(1)} kW` : '',
          artTall: true,
          node: (
            <span className={styles.rangeCard}>
              <RangeShot models={inRange} products={products} />
              {span && (
                <SpanGlyph minKw={span.minKw} maxKw={span.maxKw} needKw={kwValue}
                  floorKw={EVERYTHING.minKw} ceilKw={EVERYTHING.maxKw} compact />
              )}
            </span>
          ),
        };
      }),
    },
    {
      id: 'unit',
      // Only once there is something to choose between. A range where the
      // sizing lands on one unit in one colour has nothing to ask.
      question: 'Which unit?',
      hint: size
        ? `The ${size.kwMax.toFixed(2)}kW is the smallest that covers this room.${
          (size.variants || []).length > 1 ? ' Pick the finish.' : ''}`
        : 'Nothing in this range covers the room.',
      kind: 'custom',
      render: ({ value, set }) => (
        <UnitChoice
          size={size} overCapacity={overCapacity} seriesMaxKw={seriesMaxKw}
          alternatives={alternatives} kw={kwValue} value={value} set={set}
          products={products} onBrochure={setBrochure}
        />
      ),
    },
    {
      id: 'mount',
      question: 'What will the outdoor unit be installed on?',
      hint: 'What it stands on or hangs off. It is the one thing that changes what goes on the van beyond the standard kit.',
      kind: 'choice',
      options: spec.mounts.map(m => ({
        value: m.key, label: m.label, sub: m.sub,
        node: <MountGlyph kind={m.key} />,
      })),
    },
    {
      id: 'runKind',
      question: 'Is it a back-to-back install?',
      hint: `Straight through the wall, outdoor unit on the other side. That is ${spec.rules.minPipeMetres} metres of pipe and cable, which is the minimum either way.`,
      kind: 'choice',
      options: [
        { value: 'backToBack', label: 'Yes, back to back',
          sub: 'Through the wall, unit on the other side',
          node: <UnitGlyph kind="backToBack" /> },
        { value: 'run', label: 'No, it runs further',
          sub: 'Around the house, up a wall, or along a soffit',
          node: <UnitGlyph kind="run" /> },
      ],
    },
    {
      id: 'pipeRun',
      // The branch: a back-to-back is never asked how long the run is, and
      // never has to answer "3".
      when: a => a.runKind === 'run',
      question: 'How long is the run?',
      hint: `Indoor unit to outdoor unit, following the pipe. Under ${spec.rules.minPipeMetres}m is priced as ${spec.rules.minPipeMetres}m.`,
      kind: 'number',
      unit: 'm',
      min: 1,
      max: 30,
      step: 0.5,
      placeholder: '6',
    },
    {
      id: 'condensate',
      question: 'Does it need a condensate pump?',
      hint: 'Where the drain cannot fall away on its own — an internal wall, a unit below the outlet, or a run that has to climb.',
      kind: 'choice',
      options: [
        { value: false, label: 'No', sub: 'The drain falls away on its own',
          node: <DrainGlyph pump={false} /> },
        { value: true, label: 'Yes, a pump', sub: 'The condensate has to be lifted',
          node: <DrainGlyph pump /> },
      ],
    },
    {
      id: 'corners',
      question: 'Any corners in the trunking?',
      hint: 'A bend where the trunking turns — round a corner of the house, or up under a soffit. Each one is its own fitting.',
      kind: 'choice',
      options: [
        { value: false, label: 'None', sub: 'The trunking runs straight',
          node: <CornerGlyph bends={0} /> },
        { value: true, label: 'Yes, there are bends', sub: 'Say how many next',
          node: <CornerGlyph bends={2} /> },
      ],
    },
    {
      id: 'cornerCount',
      // Only where there are corners to count. A straight run is never asked
      // and never has to answer "0".
      when: a => a.corners === true,
      question: 'How many bends?',
      hint: 'Count every turn the trunking makes.',
      kind: 'number',
      unit: 'bends',
      min: 1,
      max: 20,
      step: 1,
      placeholder: '2',
    },
  ], [brand, linked.brand, size, overCapacity, seriesMaxKw, alternatives, kwValue, products, spec]);

  const chosenModel = useMemo(
    () => variants.find(v => v.model === answers.unit) || null,
    [variants, answers.unit]);

  // Every question that applies, answered. Until then there is no price: a
  // half-answered form has no total, and showing one for the ceiling height it
  // happened to default to is worse than showing nothing.
  const done = useMemo(() => {
    const shown = visibleSteps(steps, answers);
    return reachedThrough(shown, answers) >= shown.length;
  }, [steps, answers]);

  // ── The take-off ──────────────────────────────────────────────────────────
  const unitProduct = useMemo(
    () => priceProductFor(chosenModel, products),
    [chosenModel, products]);

  const plan = useMemo(() => (!done ? null : takeOff({
    pipeMetres: answers.runKind === 'run' ? Number(answers.pipeRun) : 0,
    mount: answers.mount,
    spec,
    // The chosen model carries the pipe size and the draw this unit takes, so
    // the coil and the isolator on the quote are the ones it actually needs.
    model: chosenModel,
    condensatePump: answers.condensate === true,
    corners: answers.corners === true ? Number(answers.cornerCount) || 0 : 0,
  })), [done, answers.runKind, answers.pipeRun, answers.mount,
    answers.condensate, answers.corners, answers.cornerCount, spec, chosenModel]);

  const total = useMemo(
    () => priceUp({ plan, spec, products, unit: unitProduct }),
    [plan, spec, products, unitProduct]);
  const labour = useMemo(() => labourLines({ plan, spec }), [plan, spec]);

  // One install per unit, the way the sizing calculator reports it.
  useEffect(() => { onQuantityChange?.(plan ? 1 : 0); }, [plan, onQuantityChange]);

  // ── Onto the job ──────────────────────────────────────────────────────────
  const name = chosenModel
    ? `Heat pump install — ${chosenModel.model}`
    : 'Heat pump install';

  // asQuote false stops at the proposal, so a job being priced scope by scope
  // ends up with one quote rather than one per calculator run. another: add
  // it and clear the calculator for the next item, on the same quote.
  // Cleared for the next item, which goes on the same quote as its own line.
  function startAgain() {
    setAnswers({});
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function raiseQuote(asQuote, another = false) {
    if (!total || !jobId) return;
    setBusy(another ? 'another' : asQuote ? 'quote' : 'proposal'); setErr('');
    const opts = {
      jobId, name, lines: total.lines, labour,
      quoteWording: quoteWording({ plan, lines: total.lines, unit: unitProduct, model: chosenModel }),
    };
    try {
      if (!asQuote) {
        await quoteFromBom(api, { ...opts, asQuote: false });
        setMade({ kind: 'proposal', name });
        setBusy('');
        return;
      }
      const went = await addToQuote(api, quoteFromBom, opts, { targetRef: quoteTarget, ctx: quoteCtx, another });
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

  const readBack = plan ? [
    { label: 'Room', value: `${answers.m2}m² at ${ceilingM}m` },
    { label: 'Heating load', value: `${kwValue.toFixed(2)} kW` },
    { label: 'Unit', value: chosenModel ? chosenModel.model : 'none chosen' },
    { label: 'Outdoor unit on', value: plan.mountLabel || 'nothing chosen' },
    {
      label: 'Pipe run',
      value: plan.backToBack
        ? `${plan.pipeMetres}m, back to back`
        : `${plan.pipeMetres}m`,
    },
    {
      label: 'Pair coil',
      // How much of a roll this job takes, said here so the figure on the
      // quote is not a surprise. A back-to-back is a sixth of one.
      value: plan.pipeSizeLabel
        ? `${plan.pipeSizeLabel}${plan.pipeRollMetres > 0
          ? `, ${plan.pipeMetres}m off a ${plan.pipeRollMetres}m roll` : ''}`
        : 'standard',
    },
    { label: 'Isolator', value: plan.isolatorLabel || 'standard' },
    {
      label: 'Trunking',
      // The metres first, because that is the thing somebody can check against
      // the wall; the lengths are how it gets bought.
      value: `${plan.trunkingMetres}m — ${plan.trunkingLengths} × ${plan.trunkingLengthM}m${
        plan.corners > 0 ? `, ${plan.corners} bend${plan.corners === 1 ? '' : 's'}` : ''}`,
    },
    ...(plan.condensatePump ? [{ label: 'Condensate', value: 'Pumped' }] : []),
  ] : [];

  // What the unit's own table will not stand behind, said out loud rather than
  // quoted quietly. Neither stops a quote: the person in front of the customer
  // is the one who decides what to do about it.
  const warnings = [];
  if (plan?.overPipeLimit) {
    warnings.push(`${chosenModel?.model} is rated to ${plan.maxPipeM}m of pipe and this run is ${plan.pipeMetres}m. Check it against the manufacturer's table before it goes out.`);
  }
  if (plan?.isolatorUnknown) {
    warnings.push(`${chosenModel?.model} draws up to ${plan.maxAmps}A, which is more than any isolator set up in Presenter Setup. The standard one is on the quote instead.`);
  }

  if (loading) return <div className={styles.loading}>Loading the price list…</div>;

  const systemBar = (
    <div role="radiogroup" aria-label="Which sort of heat pump" data-testid="heatpump-system"
      style={{ display: 'flex', gap: 8, flexWrap: 'wrap', padding: '12px 16px 0', maxWidth: 980, margin: '0 auto' }}>
      {SYSTEM_KINDS.map(k => (
        <button key={k.value} type="button" role="radio" aria-checked={system === k.value} onClick={() => setSystem(k.value)}
          style={{ flex: '1 1 200px', textAlign: 'left', padding: '10px 14px', borderRadius: 10, cursor: 'pointer',
            border: system === k.value ? '2px solid #2563eb' : '1px solid #cbd5e1', background: system === k.value ? '#eff6ff' : '#fff' }}>
          <strong style={{ display: 'block', fontSize: 15 }}>{k.label}</strong>
          <span style={{ fontSize: 12, color: '#64748b' }}>{k.sub}</span>
        </button>
      ))}
    </div>
  );
  if (system !== 'highwall') {
    return (
      <>
        {systemBar}
        <HeatpumpSystemWizard key={system} kind={system} jobId={jobId} installSpec={spec} products={products}
          onPick={onPick} onQuantityChange={onQuantityChange} />
      </>
    );
  }

  return (
    <>
    {systemBar}
    <div className={styles.page}>
      <StepFlow steps={steps} answers={answers} onAnswer={setAnswer}>
        <CalcResult
          name={name} total={total} labour={labour} readBack={readBack}
          warnings={warnings}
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
      </StepFlow>

      {brochure && (
        <BrochureView productId={brochure.id} name={brochure.name}
          onClose={() => setBrochure(null)} />
      )}
    </div>
    </>
  );
}

/** The room, typed either way round. */
function RoomSize({ value, set }) {
  const [length, setLength] = useState('');
  const [width, setWidth] = useState('');
  const [area, setArea] = useState(value ? String(value) : '');

  function sides(l, w) {
    setLength(l); setWidth(w);
    const a = (parseFloat(l) || 0) * (parseFloat(w) || 0);
    setArea(a > 0 ? String(Math.round(a * 10) / 10) : '');
  }

  const usable = parseFloat(area) || 0;

  return (
    <div className={styles.roomBlock}>
      <div className={styles.sideRow}>
        <label>
          <span>Length</span>
          <input type="number" inputMode="decimal" min="0" step="0.1" value={length}
            onChange={e => sides(e.target.value, width)} placeholder="" />
          <em>m</em>
        </label>
        <span className={styles.times}>×</span>
        <label>
          <span>Width</span>
          <input type="number" inputMode="decimal" min="0" step="0.1" value={width}
            onChange={e => sides(length, e.target.value)} placeholder="" />
          <em>m</em>
        </label>
      </div>

      <p className={styles.orType}>or type the floor area straight in</p>
      <label className={styles.areaRow}>
        <input type="number" inputMode="decimal" min="0" step="0.1" value={area}
          onChange={e => setArea(e.target.value)} placeholder="" />
        <em>m²</em>
      </label>

      {usable > 0 && (
        <button type="button" className={styles.go} onClick={() => set(Math.round(usable * 10) / 10)}>
          Next · {Math.round(usable * 10) / 10}m²
        </button>
      )}
    </div>
  );
}

/** Which unit, out of the sizes the range comes in. */
function UnitChoice({ size, overCapacity, seriesMaxKw, alternatives, kw, value, set, products, onBrochure }) {
  const money = cents => (cents / 100).toLocaleString('en-NZ', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });

  if (!(kw > 0)) {
    return <p className={styles.unitNone}>Answer the room questions first and the sizing lands here.</p>;
  }

  if (overCapacity) {
    return (
      <div className={styles.unitNone}>
        <p>
          This room needs <strong>{kw.toFixed(2)} kW</strong>, and the biggest unit in this
          range covers {seriesMaxKw.toFixed(2)} kW. One unit will not do it.
        </p>
        {alternatives.length > 0 && (
          <p className={styles.alts}>
            Ranges that do go big enough: {alternatives.slice(0, 4)
              .map(a => `${a.brand} ${a.series} (to ${a.kwMax.toFixed(2)}kW)`).join(', ')}.
            Go back and pick one, or quote two units.
          </p>
        )}
      </div>
    );
  }

  const variants = size?.variants || [];
  if (!variants.length) return <p className={styles.unitNone}>Nothing in this range to pick from.</p>;

  return (
    <div className={styles.unitList}>
      {variants.map(v => {
        const priced = priceProductFor(v, products);
        const on = value === v.model;
        return (
          // Not a <button>: the card carries a brochure button of its own, and
          // a button inside a button is markup the browser takes apart.
          <div key={v.model}
            role="radio"
            aria-checked={on}
            tabIndex={0}
            className={on ? styles.unitCardOn : styles.unitCard}
            onClick={() => set(v.model)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); set(v.model); }
            }}>
            {/* The picture off the Price List. A unit with none keeps the room
                for it, so a row of cards does not go ragged where one product
                has no photo. */}
            <span className={styles.unitShot}>
              {priced?.has_image
                ? <ProductImage productId={priced.id} size="full" alt={priced.name}
                    className={styles.unitImg} />
                : <span className={styles.unitNoShot} aria-hidden="true" />}
            </span>

            {/* A range with colours labels them by colour; one without has
                nothing to tell its variants apart, so the description is the
                name and the bare model code would just repeat itself. */}
            <span className={styles.unitName}>
              {variantLabel(v) === v.model ? (v.description || v.model) : variantLabel(v)}
            </span>
            <span className={styles.unitModel}>{v.model}</span>
            <span className={styles.unitKw}>{v.kwMax.toFixed(2)} kW</span>
            {v.pipeGasMm > 0 && (
              <span className={styles.unitSpec}>
                Pipe {v.pipeLiquidMm} / {v.pipeGasMm}mm{v.maxAmps > 0 ? ` · ${v.maxAmps}A` : ''}
              </span>
            )}
            <span className={styles.unitPrice}>
              {priced ? `${money(priced.unit_price)} + GST` : 'not on the Price List'}
            </span>

            {priced?.has_brochure && onBrochure && (
              <button type="button" className={styles.unitBrochure}
                onClick={e => { e.stopPropagation(); onBrochure({ id: priced.id, name: priced.name }); }}>
                Brochure
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
