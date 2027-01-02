import { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import api from '../../lib/api';
import StepFlow, { visibleSteps, reachedThrough } from '../../components/calc/StepFlow';
import CalcResult from '../../components/calc/CalcResult';
import { quoteFromBom } from '../../components/calc/bomToQuote';
import { usePresenterQuote, addToQuote } from './presenterQuote';
import { combineWording } from './palingFence';
import { INSULATION } from './heatpumpSizing';
import { priceDucted, priceMulti } from './heatpumpSystems';
import { MountGlyph, InsulationGlyph, RoomGlyph } from './heatpumpArt';
import styles from './HeatpumpWizard.module.css';
import wiz from './PalingFenceWizard.module.css';

// Whole-home ducted and multi-split (Kyle, 2/1/2027), a question at a time
// like the single-room calculator. The sizing and pricing, and every default
// behind them, are in heatpumpSystems.js; the units come off the Price List.

const money = cents => (cents / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const CEILINGS = [
  { value: 2.4, label: '2.4m', sub: 'Standard' },
  { value: 2.55, label: '2.55m', sub: 'A little over standard' },
  { value: 2.7, label: '2.7m', sub: 'High stud' },
];

/** The rooms of a multi-split, each with its floor area. Held here until Next. */
function Rooms({ value, set }) {
  const [rooms, setRooms] = useState(() => (Array.isArray(value) && value.length ? value : [{ name: 'Living', m2: '' }, { name: 'Bedroom 1', m2: '' }]));
  const change = (i, patch) => setRooms(r => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const ready = rooms.length >= 2 && rooms.every(r => Number(r.m2) > 0);
  return (
    <div className={wiz.runsBlock}>
      <div className={wiz.typed}>
        {rooms.map((r, i) => (
          <label key={i} className={wiz.typedRow}>
            <input type="text" aria-label={`Room ${i + 1} name`} value={r.name} onChange={e => change(i, { name: e.target.value })} style={{ width: 140 }} />
            <input type="number" inputMode="decimal" min="0" step="0.5" aria-label={`Room ${i + 1} floor area`}
              value={r.m2} onChange={e => change(i, { m2: e.target.value })} />
            <em>m²</em>
            {rooms.length > 2 && <button type="button" className={wiz.ghost} onClick={() => setRooms(x => x.filter((_, j) => j !== i))} aria-label={`Take out room ${i + 1}`}>×</button>}
          </label>
        ))}
      </div>
      <div className={wiz.runActions}>
        {rooms.length < 8 && <button type="button" className={wiz.ghost} onClick={() => setRooms(x => [...x, { name: `Bedroom ${x.length}`, m2: '' }])}>Add a room</button>}
        <button type="button" className={wiz.go} disabled={!ready}
          onClick={() => set(rooms.map((r, i) => ({ name: String(r.name || '').trim() || `Room ${i + 1}`, m2: Number(r.m2) })))}>Next</button>
      </div>
    </div>
  );
}

export default function HeatpumpSystemWizard({ kind, jobId, installSpec, products, onPick, onQuantityChange }) {
  const [answers, setAnswers] = useState({});
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [made, setMade] = useState(null);
  const quoteCtx = usePresenterQuote();
  const quoteTarget = useRef(null);
  const ducted = kind === 'ducted';
  const mounts = useMemo(() => installSpec?.mounts || [], [installSpec]);

  const setAnswer = useCallback((id, value) => { setMade(null); setAnswers(a => ({ ...a, [id]: value })); }, []);

  const steps = useMemo(() => [
    ducted ? {
      id: 'm2', question: 'How much floor does it heat?',
      hint: 'The heated floor area, all the rooms with an outlet together.',
      kind: 'number', unit: 'm²', min: 10, max: 600, step: 1, placeholder: '',
    } : {
      id: 'rooms', question: 'Which rooms get an indoor unit?',
      hint: 'Each room is sized on its own and gets the indoor unit that covers it. Two rooms or more.',
      kind: 'custom', render: ({ value, set }) => <Rooms value={value} set={set} />,
    },
    {
      id: 'ceiling', question: 'How high are the ceilings?', hint: 'It is the volume that decides the load.',
      kind: 'choice', options: CEILINGS.map(c => ({ ...c, node: <RoomGlyph heightM={c.value} /> })),
    },
    {
      id: 'insulation', question: 'How well does the house hold its heat?', hint: 'A draughty single-glazed house needs about a fifth more.',
      kind: 'choice', options: INSULATION.map(i => ({ value: i.value, label: i.label, sub: i.sub, node: <InsulationGlyph kind={i.value} /> })),
    },
    ...(ducted ? [{
      id: 'outlets', question: 'How many outlets?', hint: 'One in each room it heats is usual; a big living area can take two.',
      kind: 'number', unit: 'outlets', min: 1, max: 20, step: 1, placeholder: '',
    }] : []),
    {
      id: 'pipe', question: ducted ? 'How far from the indoor unit to the outdoor unit?' : 'How far is each indoor unit from the outdoor unit, on average?',
      hint: 'The refrigerant pipe run, in metres. Five metres if you are not sure.',
      kind: 'number', unit: 'm', min: 1, max: 50, step: 0.5, placeholder: '',
    },
    {
      id: 'mount', question: 'What will the outdoor unit be installed on?', hint: 'What it stands on or hangs off.',
      kind: 'choice', options: mounts.map(m => ({ value: m.key, label: m.label, sub: m.sub, node: <MountGlyph kind={m.key} /> })),
    },
  ], [ducted, mounts]);

  const shown = visibleSteps(steps, answers);
  const done = reachedThrough(shown, answers) >= shown.length;

  const result = useMemo(() => {
    if (!done) return null;
    const common = { ceilingM: answers.ceiling, insulation: answers.insulation, mount: answers.mount, installSpec, products };
    return ducted
      ? priceDucted({ ...common, m2: answers.m2, outlets: answers.outlets, pipeMetres: answers.pipe })
      : priceMulti({ ...common, rooms: answers.rooms || [], pipePerHeadM: answers.pipe });
  }, [done, ducted, answers, installSpec, products]);
  const total = result?.lines ? result : null;
  const name = total?.name || (ducted ? 'Ducted heat pump' : 'Multi-split heat pump');

  useEffect(() => { onQuantityChange?.(total ? 1 : 0); }, [total, onQuantityChange]);

  async function raiseQuote(asQuote, another = false) {
    if (!total || !jobId) return;
    setBusy(another ? 'another' : asQuote ? 'quote' : 'proposal'); setErr('');
    const [worded] = combineWording([{ wording: total.wording }]);
    const opts = { jobId, name, lines: total.lines, labour: total.labour, quoteWording: worded,
      mediaProductId: (ducted ? total.unit : total.outdoor)?.productId || null };
    try {
      if (!asQuote) {
        await quoteFromBom(api, { ...opts, asQuote: false });
        setMade({ kind: 'proposal', name }); setBusy('');
        return;
      }
      const went = await addToQuote(api, quoteFromBom, opts, { targetRef: quoteTarget, ctx: quoteCtx, another });
      if (went === 'navigated') return;
      if (another) { setAnswers({}); window.scrollTo({ top: 0, behavior: 'smooth' }); }
      setMade({ kind: 'added', name, another }); setBusy('');
    } catch (e) {
      setErr(e.response?.data?.error || (asQuote ? 'Could not add this to a quote' : 'Could not save this as a proposal'));
      setBusy('');
    }
  }

  const readBack = total ? (ducted ? [
    { label: 'Heating load', value: `${total.loadKw}kW for ${answers.m2}m² at ${answers.ceiling}m` },
    { label: 'Unit', value: `${total.unit.product.name} (${total.unit.heatKw}kW heating)` },
    { label: 'Outlets', value: `${total.outlets}, with ${total.lines.find(l => l.key === 'duct')?.qty}m of duct` },
    { label: 'Labour', value: `${total.hours} hours` },
  ] : [
    { label: 'Heating load', value: `${total.loadKw}kW over ${total.rooms.length} rooms` },
    { label: 'Outdoor unit', value: `${total.outdoor.product.name} (${total.outdoor.heatKw}kW, up to ${total.outdoor.maxHeads} indoor units)` },
    ...total.rooms.map(r => ({ label: r.name, value: `${r.m2}m² needs ${r.loadKw}kW: ${r.head.product.name} (${r.head.heatKw}kW)` })),
    { label: 'Labour', value: `${total.hours} hours` },
  ]) : [];

  // Sized, but nothing on the Price List covers it.
  let waiting = null;
  if (done && !total && result) {
    if (ducted) {
      waiting = result.units.length
        ? `The heating load is ${result.loadKw}kW, more than the biggest ducted unit on the Price List (${result.units.at(-1).heatKw}kW). Two systems, or a bigger unit added to the Price List.`
        : 'No ducted units were found on the Price List. Add them, or list them in Presenter Setup › Heat Pump Install Calculator › Ducted and multi-split.';
    } else if (!result.heads.length || !result.outdoors.length) {
      waiting = 'No multi-split indoor or outdoor units were found on the Price List. Add them, or list them in Presenter Setup › Heat Pump Install Calculator › Ducted and multi-split.';
    } else if (result.short.length) {
      waiting = `No multi-split indoor unit on the Price List covers ${result.short.map(r => `${r.name} (${r.loadKw}kW)`).join(', ')}.`;
    } else {
      waiting = `No multi-split outdoor unit on the Price List covers ${result.loadKw}kW with ${result.rooms.length} indoor units. Two outdoor units, or fewer rooms.`;
    }
  }

  return (
    <div className={styles.page}>
      {total && (
        <div className={wiz.livePrice} aria-live="polite" data-testid="live-price">
          <span className={wiz.liveLabel}>Total</span>
          <strong>${money(total.incGst)}</strong>
          <span className={wiz.liveSub}>incl. GST · {name}</span>
        </div>
      )}
      <StepFlow steps={steps} answers={answers} onAnswer={setAnswer}>
        <CalcResult
          total={total} labour={total?.labour || []} readBack={readBack} name={name} waiting={waiting}
          warnings={total?.missing?.length ? [`Nothing picked on the Price List for: ${total.missing.join(', ')}. Set it in Presenter Setup › Heat Pump Install Calculator.`] : []}
          jobId={jobId} busy={busy} err={err} made={made}
          onQuote={() => raiseQuote(true)} onProposal={() => raiseQuote(false)} onAnother={() => raiseQuote(true, true)}
          intoQuote={!!(quoteCtx.quoteId || quoteTarget.current)}
          onPickAll={onPick && (() => { for (const l of total.lines) if (l.product && l.qty > 0) onPick({ ...l.product, quantity: l.qty }); })}
        />
        {total?.noLabour && <p style={{ color: '#64748b', fontSize: 13 }}>No hourly rate is set for ducted and multi-split installs yet (Presenter Setup › Heat Pump Install Calculator).</p>}
      </StepFlow>
    </div>
  );
}
