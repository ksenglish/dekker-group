import { useState, useEffect, useMemo, useCallback } from 'react';
import api from '../../lib/api';
import RunPlanner, { segmentsOf } from '../../components/plan/RunPlanner';
import StepFlow, { visibleSteps, reachedThrough } from '../../components/calc/StepFlow';
import { quoteFromBom, kitFromBom, describeBom } from '../../components/calc/bomToQuote';
import { takeOff, priceUp, readSpec } from './palingFence';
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

const NEW_RUN_M = 10;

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
      if (id === 'gates' && !value) delete next.gateWidth;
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
        placeholder: '0.9',
      },
    ];
  }, [spec, answers.measure, answers.height, answers.gates]);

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
  // ends up with one quote rather than one per calculator run.
  async function raiseQuote(asQuote) {
    if (!total || !jobId) return;
    setBusy(asQuote ? 'quote' : 'proposal'); setErr('');
    try {
      const made = await quoteFromBom(api, { asQuote, jobId, name, lines: total.lines, labour });
      if (asQuote && made.quote?.id) { window.location.href = `/quotes/${made.quote.id}`; return; }
      setMade({ kind: 'proposal', name });
      setBusy('');
    } catch (e) {
      setErr(e.response?.data?.error
        || (asQuote ? 'Could not raise a quote from this' : 'Could not save this as a proposal'));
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

  if (loading) return <div className={styles.loading}>Loading the price list…</div>;

  return (
    <div className={styles.page}>
      <StepFlow steps={steps} answers={answers} onAnswer={setAnswer}>
        <Result
          plan={plan} total={total} labour={labour} name={name}
          jobId={jobId} busy={busy} err={err} made={made}
          onQuote={() => raiseQuote(true)} onProposal={() => raiseQuote(false)} onKit={saveKit}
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

/** What it comes to, and the two things worth doing with it. */
function Result({ plan, total, labour, name, jobId, busy, err, made, onQuote, onProposal, onKit, onPickAll }) {
  if (!plan || !total) {
    return <p className={styles.waiting}>Answer the questions above and the price lands here.</p>;
  }
  return (
    <div className={styles.result}>
      <p className={styles.resultEyebrow}>{name}</p>
      <h2 className={styles.resultTitle}>${money(total.incGst)}</h2>
      <p className={styles.resultSub}>
        including GST · ${money(total.exGst)} + GST
      </p>

      <ul className={styles.readBack}>
        <li><span>Fence</span><strong>{plan.fenceMetres}m over {plan.runCount} run{plan.runCount === 1 ? '' : 's'}</strong></li>
        <li><span>Posts</span><strong>{plan.posts} at {plan.postLengthMm}mm, {plan.concreteBags} bags</strong></li>
        <li><span>Bays</span><strong>{plan.bays}, widest {(plan.widestBayMm / 1000).toFixed(2)}m</strong></li>
        <li><span>Palings</span><strong>{plan.palings} at {plan.palingCoverMm}mm cover</strong></li>
        {plan.openings > 0 && (
          <li><span>Gateways</span><strong>{plan.openings} at {(plan.openingWidthMm / 1000).toFixed(2)}m</strong></li>
        )}
      </ul>

      <table className={styles.lines}>
        <tbody>
          {total.lines.map(l => (
            <tr key={l.key} className={l.product ? '' : styles.lineMissing}>
              <td>{l.product?.name || l.label}</td>
              <td className={styles.num}>{l.qty}</td>
              <td className={styles.num}>{l.product ? `$${money(l.total)}` : 'nothing picked'}</td>
            </tr>
          ))}
          {labour.map(l => (
            <tr key={l.label}>
              <td>{l.label}</td>
              <td className={styles.num}>{l.quantity}</td>
              <td className={styles.num}>${money(l.charge * l.quantity)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {total.missing.length > 0 && (
        <p className={styles.missing}>
          Nothing is picked on the Price List for {total.missing.join(', ').toLowerCase()},
          so the figure above is light by whatever they cost. Set them in Presenter Setup.
        </p>
      )}

      {err && <p className={styles.err}>{err}</p>}
      {made?.kind === 'kit' && (
        <p className={styles.ok}>Saved to the Price List as “{made.name}”.</p>
      )}
      {made?.kind === 'proposal' && (
        <p className={styles.ok}>
          Saved to this job as a proposal. Raise it as a quote from the job&rsquo;s
          Proposals, together with anything else being priced for the same job.
        </p>
      )}

      <div className={styles.actions}>
        {jobId ? (
          made?.kind !== 'proposal' && (
            <>
              <button type="button" className={styles.primary} disabled={!!busy} onClick={onQuote}>
                {busy === 'quote' ? 'Raising…' : 'Add to the job as a quote'}
              </button>
              {onProposal && (
                <button type="button" className={styles.secondary} disabled={!!busy} onClick={onProposal}>
                  {busy === 'proposal' ? 'Saving…' : 'Keep as a proposal'}
                </button>
              )}
            </>
          )
        ) : (
          onPickAll && (
            <button type="button" className={styles.primary} onClick={onPickAll}>
              Add these to the quote
            </button>
          )
        )}
        <button type="button" className={styles.secondary} disabled={!!busy} onClick={onKit}>
          {busy === 'kit' ? 'Saving…' : 'Save as a kit on the Price List'}
        </button>
      </div>
      {jobId && (
        <p className={styles.note}>
          Goes on as one line at ${money(total.exGst)} + GST, with each product&rsquo;s
          Quote Description under it. The posts, palings and concrete are still there
          to be ordered once the quote is accepted.
        </p>
      )}
    </div>
  );
}
