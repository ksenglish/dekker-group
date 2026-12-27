import { useEffect, useMemo, useRef, useCallback, useState } from 'react';
import styles from './StepFlow.module.css';

/**
 * One question at a time, down a page.
 *
 * A calculator used to be a grid of fields: height, cap, gateways, all at
 * once, in boxes the size of a postage stamp. That is fine for somebody who
 * already knows what a rail is and is terrible in front of a customer on a
 * phone, which is where these are actually used.
 *
 * So: one question fills the screen, answering it scrolls to the next, and
 * the ones that do not apply are never asked. A question nobody has reached
 * yet is not rendered at all, which is what stops the page being a wall of
 * boxes again by another name.
 *
 * The arithmetic is not in here and never should be. This takes a list of
 * questions and gives back answers; what a paling fence costs is the paling
 * calculator's business.
 *
 * A step:
 *   id        what the answer is filed under
 *   question  asked as a heading
 *   hint      the smaller line under it
 *   when      (answers) => boolean — left out, always asked
 *   kind      'choice' | 'number' | 'custom'
 *   options   [{ value, label, sub, image, node }] for a choice
 *   render    ({ value, set, answers, next }) => node, for a custom step
 *   summary   (value, answers) => string, for the strip at the top
 *   optional  true if it can be passed without an answer
 *
 * Try before choosing (Kyle, 28/12/2026), for a calculator that draws what is
 * picked: `preview(stepId)` true for a step makes tapping an option show it
 * (onPreview(id, value)) without answering; its Next button answers. `aside`
 * is kept in view beside the questions (above them on a phone): the drawing.
 */

/** The steps that apply, given what has been answered so far. */
export function visibleSteps(steps, answers) {
  return steps.filter(s => (typeof s.when === 'function' ? s.when(answers) : true));
}

/**
 * How far down the list somebody has got.
 *
 * The first step with no answer, which is the one to show and stop at. A
 * step marked optional counts as reached once the one before it is answered,
 * because "no gateways" is an answer nobody will think to give.
 */
export function reachedThrough(steps, answers) {
  let i = 0;
  for (; i < steps.length; i++) {
    const s = steps[i];
    const has = answers[s.id] !== undefined && answers[s.id] !== null && answers[s.id] !== '';
    if (!has && !s.optional) return i;
  }
  return i;
}

const smooth = () =>
  (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

export default function StepFlow({
  steps, answers, onAnswer, children, className = '', preview = null, onPreview = null, aside = null,
}) {
  // The option being tried on a step, not yet its answer.
  const [trying, setTrying] = useState(null);
  const tryOn = (id, value) => { setTrying(id == null ? null : { id, value }); onPreview?.(id, value); };
  // The Next for an option being tried, brought into view once it's drawn.
  const tryBar = useRef(null);
  useEffect(() => {
    if (!trying) return undefined;
    const t = setTimeout(() => tryBar.current?.scrollIntoView({ block: 'nearest', behavior: smooth() }), 120);
    return () => clearTimeout(t);
  }, [trying]);
  const shown = useMemo(() => visibleSteps(steps, answers), [steps, answers]);
  const reached = reachedThrough(shown, answers);
  // The one being asked, plus everything behind it, plus the result once the
  // questions are done. Nothing ahead: a question that has not been reached
  // may not even apply yet, and rendering it would answer it in advance.
  const upto = Math.min(reached, shown.length - 1);
  const live = shown.slice(0, upto + 1);
  const done = reached >= shown.length;
  const inlineAt = trying?.id || (done ? null : live[upto]?.id);

  const panels = useRef({});
  const lastDown = useRef(null);
  const pending = useRef(null);
  useEffect(() => () => clearTimeout(pending.current), []);

  const goTo = useCallback(id => {
    const el = panels.current[id];
    if (el) el.scrollIntoView({ behavior: smooth(), block: 'start' });
  }, []);

  // Answering scrolls on. Done here rather than in the click handler because
  // which question comes next depends on the answer just given — a fence with
  // no gateways never gets asked how wide they are — and that is not known
  // until the answers have actually changed.
  useEffect(() => {
    const target = done ? '__result__' : shown[Math.min(reached, shown.length - 1)]?.id;
    if (!target || target === lastDown.current) return;
    // First paint is the top of the form, not a scroll to it.
    if (lastDown.current === null) { lastDown.current = target; return; }
    lastDown.current = target;
    // The timer is deliberately not cleared when this effect re-runs. It
    // re-runs on every render, and answering a question causes several; a
    // cleanup that cancelled the pending scroll would never reschedule it,
    // because lastDown already names the target and the next run returns
    // early. The question appeared and the page simply stayed put.
    clearTimeout(pending.current);
    pending.current = setTimeout(() => goTo(target), 60);
  }, [reached, done, shown, goTo]);

  function answer(step, value) {
    if (trying) tryOn(null);
    onAnswer(step.id, value);
  }
  function tap(step, value) {
    if (!preview?.(step.id)) return answer(step, value);
    // Tapping the answer already given puts it back; anything else is tried on.
    if (value === answers[step.id]) return tryOn(null);
    tryOn(step.id, value);
  }

  const flow = (
    <div className={`${styles.flow} ${aside ? styles.flowSide : ''} ${className}`}>
      {live.map((step, i) => {
        const value = answers[step.id];
        const answered = value !== undefined && value !== null && value !== '';
        const tried = trying?.id === step.id ? trying.value : undefined;
        const shownValue = tried !== undefined ? tried : value;
        return (
          <section
            key={step.id}
            ref={el => { panels.current[step.id] = el; }}
            className={`${styles.panel} ${answered && i < upto ? styles.behind : ''}`}
            aria-labelledby={`q-${step.id}`}
          >
            <div className={styles.inner}>
              <p className={styles.count}>
                Question {i + 1}{shown.length > live.length ? '' : ` of ${shown.length}`}
              </p>
              <h2 className={styles.question} id={`q-${step.id}`}>{step.question}</h2>
              {step.hint && <p className={styles.hint}>{step.hint}</p>}

              {step.kind === 'choice' && (
                <div className={styles.options} role="radiogroup" aria-labelledby={`q-${step.id}`}>
                  {step.options.map(o => (
                    <button
                      key={String(o.value)}
                      type="button"
                      role="radio"
                      aria-checked={shownValue === o.value}
                      className={`${styles.option} ${shownValue === o.value ? styles.optionOn : ''}`}
                      onClick={() => tap(step, o.value)}
                    >
                      {/* Taller where the picture is the point of the card —
                          a brand logo or a photograph of the unit — rather
                          than a small drawing explaining the question. */}
                      <span className={o.artTall ? styles.artTall : styles.art}>
                        {o.node || (o.image
                          ? <img src={o.image} alt="" className={styles.photo} />
                          : <span className={styles.noArt} aria-hidden="true">▢</span>)}
                      </span>
                      <span className={styles.optionLabel}>{o.label}</span>
                      {o.sub && <span className={styles.optionSub}>{o.sub}</span>}
                    </button>
                  ))}
                </div>
              )}
              {/* On a phone the drawing comes under the options it shows,
                  with Next under it, rather than beside them. */}
              {aside && inlineAt === step.id && <div className={styles.asideInline}>{aside}</div>}
              {step.kind === 'choice' && tried !== undefined && (
                <div className={styles.tryBar} ref={tryBar}>
                  <button type="button" className={styles.nextBtn} onClick={() => answer(step, tried)}>
                    {answered ? 'Use this' : 'Next'} ›
                  </button>
                  <span className={styles.tryNote}>Shown on the drawing. {answered ? 'Use this to change it, or tap the one picked to put it back.' : 'Tap another to compare.'}</span>
                </div>
              )}

              {step.kind === 'number' && (
                <NumberStep step={step} value={value}
                  onDone={v => answer(step, v)} />
              )}

              {step.kind === 'custom' && step.render({
                value,
                set: v => answer(step, v),
                answers,
                // A custom step says for itself when it is finished — a drawing
                // is not done the moment the first line is pulled out.
                next: () => {
                  const nx = shown[i + 1];
                  goTo(nx ? nx.id : '__result__');
                },
              })}

              {/* Back up, for a question already passed. Forward is the
                  answer's own job: there is nothing to go on to until one is
                  given. */}
              {i > 0 && (
                <button type="button" className={styles.back}
                  onClick={() => goTo(shown[i - 1].id)}>
                  ↑ {shown[i - 1].question}
                </button>
              )}
            </div>
          </section>
        );
      })}

      <section
        ref={el => { panels.current.__result__ = el; }}
        className={`${styles.panel} ${styles.result}`}
        aria-label="What it comes to"
      >
        <div className={styles.inner}>{children}</div>
      </section>
    </div>
  );
  if (!aside) return flow;
  return (
    <div className={styles.withAside}>
      {flow}
      <aside className={styles.aside}>{aside}</aside>
    </div>
  );
}

/**
 * A measurement typed in.
 *
 * Kept as text while it is being typed, because a half-typed "1." is not a
 * number and parsing it every keystroke is how a field eats the decimal
 * point as you reach for it.
 */
function NumberStep({ step, value, onDone }) {
  const ref = useRef(null);

  function commit() {
    const n = parseFloat(ref.current?.value);
    if (!Number.isFinite(n)) return;
    if (step.min !== undefined && n < step.min) return;
    if (step.max !== undefined && n > step.max) return;
    onDone(n);
  }

  return (
    <div className={styles.numberRow}>
      <input
        ref={ref}
        type="number"
        inputMode="decimal"
        className={styles.number}
        defaultValue={value ?? ''}
        placeholder={step.placeholder || ''}
        step={step.step || 'any'}
        min={step.min}
        max={step.max}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
      />
      {step.unit && <span className={styles.unit}>{step.unit}</span>}
      <button type="button" className={styles.go} onClick={commit}>Next</button>
    </div>
  );
}
