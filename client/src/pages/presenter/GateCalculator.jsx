import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import api from '../../lib/api';
import StepFlow, { visibleSteps, reachedThrough } from '../../components/calc/StepFlow';
import CalcResult from '../../components/calc/CalcResult';
import { quoteFromBom } from '../../components/calc/bomToQuote';
import { usePresenterQuote, addToQuote } from './presenterQuote';
import { readSpec, combineWording } from './palingFence';
import { GatePicks } from './PalingFenceWizard';
import { GATE_KINDS, POST_OPTIONS, gatesOfKind, priceStandaloneGate } from './gateCalc';
import wiz from './PalingFenceWizard.module.css';
import css from './DeckCalculator.module.css';

// The gate calculator (Kyle, 2/1/2027): a pedestrian or driveway gate on its
// own, for a job with no fencing, asked a question at a time down the page
// like the fence, deck and retaining wall calculators. The gates, their kits
// and the hours to hang them are the fence calculator's (Presenter Setup ›
// Fence Calculator › Gates); new gate posts price at the fence's post rates.
// Each gate is its own line on the quote; "Add another" prices the next.

const money = cents => (cents / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const SIDE_WORDS = { left: 'Left-hand side', right: 'Right-hand side' };
const SWING_WORDS = { in: 'Opens in, into the property', out: 'Opens out, towards the street' };

export default function GateCalculator({ jobId = null, onPick, onQuantityChange }) {
  const [spec, setSpec] = useState(() => readSpec(null));
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [answers, setAnswers] = useState({});
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [made, setMade] = useState(null);
  const quoteCtx = usePresenterQuote();
  const quoteTarget = useRef(null);

  useEffect(() => {
    let live = true;
    Promise.all([
      api.get('/settings/paling-fence').catch(() => ({ data: null })),
      api.get('/products').catch(() => ({ data: [] })),
    ]).then(([s, p]) => {
      if (!live) return;
      setSpec(readSpec(s.data));
      setProducts(Array.isArray(p.data) ? p.data : []);
      setLoading(false);
    });
    return () => { live = false; };
  }, []);

  const setAnswer = useCallback((id, value) => {
    setMade(null);
    setAnswers(a => {
      const next = { ...a, [id]: value };
      // A different kind of gate is a different gate.
      if (id === 'kind' && a.kind !== value) { delete next.gate; delete next.height; }
      if (id === 'gate' && a.gate?.[0]?.gateId !== value?.[0]?.gateId) delete next.height;
      return next;
    });
  }, []);

  const options = useMemo(() => (answers.kind ? gatesOfKind(spec, answers.kind) : []), [spec, answers.kind]);
  const pick = answers.gate?.[0] || null;
  const gate = pick?.gateId ? options.find(g => g.id === pick.gateId) || null : null;

  const steps = useMemo(() => [
    {
      id: 'kind',
      question: 'Which sort of gate?',
      hint: 'A gate on its own, where there is no new fence. For a gate in a new fence, use the fence calculator.',
      kind: 'choice',
      options: GATE_KINDS.map(k => ({ ...k, sub: `${k.sub} · ${gatesOfKind(spec, k.value).length} set up` })),
    },
    {
      id: 'gate',
      question: answers.kind === 'driveway' ? 'Which driveway gate?' : 'Which gate?',
      hint: 'Pick the range, the brand and the model, which side it hinges on as seen from the street, and which way it opens.',
      kind: 'custom',
      render: ({ value, set }) => (
        <GatePicks key={answers.kind} count={1} options={options} value={value} set={set}
          products={products} spec={spec} openingOnly={false} />
      ),
    },
    {
      id: 'posts',
      question: 'New gate posts?',
      hint: 'Dug, braced and concreted in, at the fence calculator\u2019s post rates.',
      kind: 'choice',
      options: POST_OPTIONS,
    },
    {
      id: 'height',
      // Only where the gate isn't a set height: it picks the gate posts.
      when: a => {
        const g = options.find(o => o.id === a.gate?.[0]?.gateId);
        return !!g && !g.heightMm && Number(a.posts) > 0;
      },
      question: 'How high is the gate?',
      hint: 'It picks the gate posts.',
      kind: 'choice',
      options: spec.heights.map(h => ({ value: h.mm, label: `${(h.mm / 1000).toFixed(1)}m` })),
    },
  ],
  [spec, products, options, answers.kind]);

  const shown = visibleSteps(steps, answers);
  const done = reachedThrough(shown, answers) >= shown.length;

  const priced = useMemo(() => (gate && answers.posts != null
    ? priceStandaloneGate({ gate, pick, posts: answers.posts, heightMm: answers.height, spec, products })
    : null), [gate, pick, answers.posts, answers.height, spec, products]);
  const total = done ? priced : null;
  const name = priced?.name || 'Gate';

  useEffect(() => { onQuantityChange?.(total ? 1 : 0); }, [total, onQuantityChange]);

  function startAgain() {
    setAnswers({});
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function raiseQuote(asQuote, another = false) {
    if (!total || !jobId) return;
    setBusy(another ? 'another' : asQuote ? 'quote' : 'proposal'); setErr('');
    const [worded] = combineWording([{ wording: total.wording }]);
    const opts = {
      jobId, name, lines: total.lines, labour: total.labour, quoteWording: worded,
      // The gate's own picture: the dearest part of its kit (the gate itself).
      mediaProductId: null,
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
      setErr(e.response?.data?.error || (asQuote ? 'Could not add this to a quote' : 'Could not save this as a proposal'));
      setBusy('');
    }
  }

  const readBack = total ? [
    { label: 'Gate', value: `${[gate.range, gate.brand && gate.brand !== 'Dekker built' ? gate.brand : '', gate.model].filter(Boolean).join(' · ')}${total.widthMm ? `, ${(total.widthMm / 1000).toFixed(2)}m wide` : ''}${total.heightMm ? `, ${(total.heightMm / 1000).toFixed(1)}m high` : ''}` },
    { label: 'Hinged', value: `${SIDE_WORDS[pick.hinge]}, as seen from the street` },
    { label: 'Swing', value: SWING_WORDS[pick.swing] },
    { label: 'Posts', value: POST_OPTIONS.find(o => o.value === Number(answers.posts))?.label || '' },
  ] : [];

  if (loading) return <div className={wiz.loading}>Loading the price list…</div>;
  const priceBar = priced && priced.incGst > 0;

  return (
    <div className={wiz.page}>
      {priceBar && (
        <div className={wiz.livePrice} aria-live="polite" data-testid="live-price">
          <span className={wiz.liveLabel}>{done ? 'Total' : 'So far'}</span>
          <strong>${money(priced.incGst)}</strong>
          <span className={wiz.liveSub}>incl. GST · {name.replace(/^Gate: /, '')}</span>
        </div>
      )}
      <div style={{ '--aside-top': priceBar ? '56px' : '0px', height: '100%' }}>
        <StepFlow steps={steps} answers={answers} onAnswer={setAnswer}>
          <CalcResult
            total={total} labour={total?.labour || []} readBack={readBack} name={name}
            warnings={total?.missing?.length ? [`Nothing picked on the Price List for: ${total.missing.join(', ')}. Set it in Presenter Setup › Fence Calculator.`] : []}
            jobId={jobId} busy={busy} err={err} made={made}
            onQuote={() => raiseQuote(true)} onProposal={() => raiseQuote(false)}
            onAnother={() => raiseQuote(true, true)}
            intoQuote={!!(quoteCtx.quoteId || quoteTarget.current)}
            onPickAll={onPick && (() => {
              for (const l of total.lines) if (l.product && l.qty > 0) onPick({ ...l.product, quantity: l.qty });
            })}
          />
          {total?.noLabour && (
            <p className={css.hint}>No hanging time or post rate is set for this gate yet (Presenter Setup › Fence Calculator › Gates, and the fence&rsquo;s labour rates).</p>
          )}
        </StepFlow>
      </div>
    </div>
  );
}
