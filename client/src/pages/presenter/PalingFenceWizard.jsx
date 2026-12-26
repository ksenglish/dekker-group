import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { usePresenterQuote, addToQuote } from './presenterQuote';
import api from '../../lib/api';
import RunPlanner, { segmentsOf } from '../../components/plan/RunPlanner';
import StepFlow, { visibleSteps, reachedThrough } from '../../components/calc/StepFlow';
import CalcResult from '../../components/calc/CalcResult';
import { quoteFromBom, kitFromBom, describeBom } from '../../components/calc/bomToQuote';
import { takeOff, priceUp, readSpec, quoteWording, gatesFor, priceGate, gateWording, gateName } from './palingFence';
import { FenceGlyph, MeasureGlyph } from './palingArt';
import styles from './PalingFenceWizard.module.css';

// Quoting a timber paling fence, one question at a time.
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

export default function PalingFenceWizard({ jobId, onPick, onQuantityChange }) {
  const [spec, setSpec] = useState(() => readSpec(null));
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);

  const [answers, setAnswers] = useState({});
  const [drawing, setDrawing] = useState(false);
  const [points, setPoints] = useState([]);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [made, setMade] = useState(null);
  // The quote this calculator adds to: the one the presenter was opened from,
  // else the one its first item raised. Each item is its own line on it.
  const quoteCtx = usePresenterQuote();
  const quoteTarget = useRef(null);

  useEffect(() => {
    Promise.all([
      api.get('/settings/paling-fence').then(r => r.data).catch(() => ({})),
      api.get('/products').then(r => r.data).catch(() => []),
    ]).then(([stored, list]) => {
      setSpec(readSpec(stored));
      setProducts(list);
    }).finally(() => setLoading(false));
  }, []);

  const setAnswer = useCallback((id, value) => {
    setMade(null);
    setAnswers(a => {
      const next = { ...a, [id]: value };
      // Changing how it is measured throws away what was measured the other
      // way. Keeping it would price a drawn fence off typed lengths nobody
      // can see any more.
      if (id === 'measure' && a.measure !== value) { delete next.runs; setPoints([]); }
      // No gateways means there is no width to remember. Left behind it comes
      // back the next time one is added, as a number nobody chose.
      if (id === 'gates' && !value) { delete next.gateWidth; delete next.gatePicks; }
      // A different number of gateways, or a different height, is a different
      // set of gates to pick.
      if (id === 'gates' && a.gates !== value) delete next.gatePicks;
      if (id === 'height' && a.height !== value) delete next.gatePicks;
      return next;
    });
  }, []);

  // ── The questions ─────────────────────────────────────────────────────────
  const steps = useMemo(() => {
    const tallest = Math.max(2000, ...spec.heights.map(h => h.mm));
    return [
      {
        id: 'measure',
        question: 'How shall we measure the fence?',
        hint: 'Either works. Drawing it keeps the corners, which is what decides the posts.',
        kind: 'choice',
        options: [
          { value: 'draw', label: 'Draw the fence line',
            sub: 'Press and drag out each run', node: <MeasureGlyph kind="draw" /> },
          { value: 'type', label: 'Type the lengths',
            sub: 'One run at a time, in metres', node: <MeasureGlyph kind="type" /> },
        ],
      },
      {
        id: 'runs',
        question: answers.measure === 'draw' ? 'Draw the fence line' : 'How long is each run?',
        hint: answers.measure === 'draw'
          ? 'Drag the next run off the end of the last one. Type over any measurement to make it exact.'
          : 'A run is a straight length between corners. Add one for each.',
        kind: 'custom',
        render: ({ value, set }) => (answers.measure === 'draw'
          ? <DrawnRuns value={value} onOpen={() => setDrawing(true)} />
          : <TypedRuns value={value} set={set} />),
      },
      {
        id: 'height',
        question: 'How high?',
        hint: 'Ground to the top of the palings. The rails come with the height.',
        kind: 'choice',
        options: spec.heights.map(h => ({
          value: h.mm,
          label: `${(h.mm / 1000).toFixed(1)}m`,
          sub: `${h.rails} ${h.rails === 1 ? 'rail' : 'rails'}`,
          node: <FenceGlyph heightMm={h.mm} rails={h.rails} tallestMm={tallest} />,
        })),
      },
      {
        id: 'cap',
        question: 'A cap along the top?',
        hint: 'A rail laid flat over the palings. It finishes the line off and keeps the weather off the end grain.',
        kind: 'choice',
        options: [
          { value: true, label: 'Yes, cap it', sub: 'A rail over the top',
            node: <FenceGlyph heightMm={answers.height || 1800} rails={3} cap tallestMm={tallest} /> },
          { value: false, label: 'No cap', sub: 'Palings run to the top',
            node: <FenceGlyph heightMm={answers.height || 1800} rails={3} tallestMm={tallest} /> },
        ],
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
          <GatePicks count={Number(answers.gates) || 0} options={gatesFor(spec, answers.height)}
            value={value} set={set} products={products} spec={spec} />
        ),
      },
    ];
  }, [spec, products, answers.measure, answers.height, answers.gates]);

  // Every question that applies, answered. Until then there is no take-off:
  // a half-answered form has no price, and showing one for the height it
  // happened to default to is worse than showing nothing.
  const done = useMemo(() => {
    const shown = visibleSteps(steps, answers);
    return reachedThrough(shown, answers) >= shown.length;
  }, [steps, answers]);

  // ── The take-off ──────────────────────────────────────────────────────────
  const runs = useMemo(() => (answers.runs || []).filter(m => m > 0), [answers.runs]);
  const plan = useMemo(() => (!done ? null : takeOff({
    runs,
    heightMm: answers.height,
    spec,
    topCap: answers.cap === true,
    openings: Number(answers.gates) || 0,
    openingWidthMm: Math.round((Number(answers.gateWidth) || 0) * 1000),
  })), [done, runs, answers.height, answers.cap, answers.gates, answers.gateWidth, spec]);

  const total = useMemo(() => priceUp({ plan, spec, products }), [plan, spec, products]);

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
    const h = spec.heights.find(x => x.mm === Number(answers.height));
    return h?.mediaProductId || null;
  }, [spec, answers.height]);

  useEffect(() => { onQuantityChange?.(plan ? plan.fenceMetres : 0); }, [plan, onQuantityChange]);

  // What the hours come to, kept apart from the materials because a proposal
  // wants them as their own lines with their own cost against them.
  const labour = useMemo(() => {
    if (!plan) return [];
    const l = spec.labour || {};
    return [
      { label: 'Install the fence', quantity: plan.fenceMetres,
        charge: Math.round((l.perMetre || 0) * 100), cost: Math.round((l.costPerMetre || 0) * 100) },
      { label: 'Dig and concrete the posts', quantity: plan.posts,
        charge: Math.round((l.perPost || 0) * 100), cost: Math.round((l.costPerPost || 0) * 100) },
    ].filter(x => x.quantity > 0 && x.charge > 0);
  }, [plan, spec]);

  // ── Onto the job ──────────────────────────────────────────────────────────
  const name = plan
    ? `Paling fence — ${plan.fenceMetres}m at ${(plan.heightMm / 1000).toFixed(1)}m`
    : 'Paling fence';

  // asQuote false stops at the proposal, so a job being priced scope by scope
  // ends up with one quote rather than one per calculator run. another: add
  // it and clear the calculator for the next item, on the same quote.
  // Cleared for the next item, which goes on the same quote as its own line.
  function startAgain() {
    setAnswers({}); setPoints([]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function raiseQuote(asQuote, another = false) {
    if (!total || !jobId) return;
    setBusy(another ? 'another' : asQuote ? 'quote' : 'proposal'); setErr('');
    const opts = {
      jobId, name, lines: total.lines, labour,
      quoteWording: quoteWording({ plan, lines: total.lines, gatesPicked: gates.length }),
      mediaProductId: fenceMedia,
    };
    // Each gate is its own line on the same quote, after the fence.
    const gateOpts = gates.map(g => ({
      jobId, name: g.name, lines: g.priced.lines, labour: g.priced.labour,
      quoteWording: gateWording({ gate: g.gate, pick: g.pick, widthMm: g.widthMm, heightMm: plan.heightMm, lines: g.priced.lines }),
    }));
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
    { label: 'Posts', value: `${plan.posts} at ${plan.postLengthMm}mm, ${plan.concreteBags} bags` },
    { label: 'Bays', value: `${plan.bays}, widest ${(plan.widestBayMm / 1000).toFixed(2)}m` },
    { label: 'Palings', value: `${plan.palings} at ${plan.palingCoverMm}mm cover` },
    ...(plan.openings > 0
      ? [{ label: 'Gateways', value: `${plan.openings} at ${(plan.openingWidthMm / 1000).toFixed(2)}m` }]
      : []),
    ...gates.map(g => ({
      label: `Gate ${g.i + 1}`,
      value: `${g.gate.model}, hinged ${g.pick.hinge}, opens ${g.pick.swing}: $${money(g.priced.incGst)} incl. GST, its own line`,
    })),
  ] : [];

  if (loading) return <div className={styles.loading}>Loading the price list…</div>;

  return (
    <div className={styles.page}>
      <StepFlow steps={steps} answers={answers} onAnswer={setAnswer}>
        <CalcResult
          total={total} labour={labour} readBack={readBack} name={name}
          note={total && <>
            Goes on as one line at ${money(total.exGst)} + GST, with each product&rsquo;s
            Quote Description under it. The posts, palings and concrete are still there
            to be ordered once the quote is accepted.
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
      </StepFlow>

      {drawing && (
        <div className={styles.drawPane} role="dialog" aria-label="Draw the fence line">
          <RunPlanner
            points={points}
            closed={false}
            onChange={({ points: next }) => setPoints(next)}
            colour="#78350f"
            fill
            hint="Press and drag to pull out the first run. Drag the next one off the end of it, and type over any measurement to make it exact."
          />
          <div className={styles.drawBar}>
            <span className={styles.drawRead}>
              {segmentsOf(points, false).length
                ? `${segmentsOf(points, false).length} run${segmentsOf(points, false).length === 1 ? '' : 's'} · ${
                  segmentsOf(points, false).reduce((t, s) => t + s.metres, 0).toFixed(2)}m`
                : 'Nothing drawn yet'}
            </span>
            <button type="button" className={styles.ghost} onClick={() => setDrawing(false)}>
              Cancel
            </button>
            <button type="button" className={styles.go}
              disabled={!segmentsOf(points, false).length}
              onClick={() => {
                setAnswer('runs', segmentsOf(points, false).map(s => s.metres));
                setDrawing(false);
              }}>
              Use this line
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The drawn answer: what is on the plan, and the way back to change it. */
function DrawnRuns({ value, onOpen }) {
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
          {runs.length ? 'Draw it again' : 'Open the plan'}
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
function GatePicks({ count, options, value, set, products, spec }) {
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
        <p style={{ color: '#64748b' }}>No gates are set up for this height yet. Add them in Presenter Setup › Timber Paling Fence › Gates. For now the gateways go on as openings only.</p>
        <button type="button" className={styles.go} onClick={() => set(picks.map(() => ({ none: true })))}>Next</button>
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
              <button type="button" style={chip(!!p.none)}
                onClick={() => change(i, { none: true, range: null, brand: null, gateId: null })}>No gate (opening only)</button>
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
