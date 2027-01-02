import { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import api from '../../lib/api';
import StepFlow, { visibleSteps, reachedThrough } from '../../components/calc/StepFlow';
import CalcResult from '../../components/calc/CalcResult';
import { quoteFromBom } from '../../components/calc/bomToQuote';
import { usePresenterQuote, addToQuote } from './presenterQuote';
import { combineWording } from './palingFence';
import { INSULATION } from './heatpumpSizing';
import { priceDucted, priceMulti, brandOf, CAVITY_MIN_M } from './heatpumpSystems';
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

/**
 * The rooms (Kyle, 2/1/2027): as many as the house has, each named (four
 * bedrooms, the lounge, the kitchen) and sized in square or cubic metres.
 * Held here until Next.
 */
function Rooms({ value, set }) {
  const blank = name => ({ name, size: '', unit: 'm2' });
  const [rooms, setRooms] = useState(() => (Array.isArray(value) && value.length ? value : [blank('Lounge'), blank('Bedroom 1')]));
  const change = (i, patch) => setRooms(r => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const ready = rooms.length >= 2 && rooms.every(r => Number(r.size) > 0);
  return (
    <div className={wiz.runsBlock}>
      <div className={wiz.typed}>
        {rooms.map((r, i) => (
          <label key={i} className={wiz.typedRow}>
            <input type="text" aria-label={`Room ${i + 1} name`} value={r.name} onChange={e => change(i, { name: e.target.value })} style={{ width: 150 }} />
            <input type="number" inputMode="decimal" min="0" step="0.5" aria-label={`Room ${i + 1} size`}
              value={r.size} onChange={e => change(i, { size: e.target.value })} />
            <select aria-label={`Room ${i + 1} unit`} value={r.unit} onChange={e => change(i, { unit: e.target.value })}>
              <option value="m2">m² floor</option>
              <option value="m3">m³ volume</option>
            </select>
            {rooms.length > 2 && <button type="button" className={wiz.ghost} onClick={() => setRooms(x => x.filter((_, j) => j !== i))} aria-label={`Take out room ${i + 1}`}>×</button>}
          </label>
        ))}
      </div>
      <div className={wiz.runActions}>
        {rooms.length < 12 && (
          <button type="button" className={wiz.ghost}
            onClick={() => setRooms(x => [...x, blank(`Bedroom ${x.filter(y => /^Bedroom/i.test(y.name)).length + 1}`)])}>Add a room</button>
        )}
        <button type="button" className={wiz.go} disabled={!ready}
          onClick={() => set(rooms.map((r, i) => ({ name: String(r.name || '').trim() || `Room ${i + 1}`, size: Number(r.size), unit: r.unit })))}>Next</button>
      </div>
    </div>
  );
}

/** The units that cover the load, by brand, smallest first: the first is the one suggested. */
function UnitPick({ fits, value, set, suggest }) {
  const brands = [...new Set(fits.map(brandOf))];
  const chip = on => ({
    padding: '10px 14px', borderRadius: 10, cursor: 'pointer', textAlign: 'left', minWidth: 220,
    border: on ? '2px solid #2563eb' : '1px solid #cbd5e1', background: on ? '#eff6ff' : '#fff',
  });
  return (
    <div className={wiz.runsBlock}>
      {brands.map(b => (
        <div key={b} style={{ marginBottom: 10 }}>
          <strong style={{ display: 'block', marginBottom: 6 }}>{b}</strong>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {fits.filter(u => brandOf(u) === b).map(u => (
              <button key={u.productId} type="button" role="radio" aria-checked={value === u.productId} style={chip(value === u.productId)} onClick={() => set(u.productId)}>
                <strong style={{ display: 'block' }}>{u.product.name}</strong>
                <span style={{ fontSize: 12, color: '#64748b' }}>
                  {u.heatKw}kW heating{u.maxHeads ? ` · up to ${u.maxHeads} indoor units` : ''} · ${money(Math.round((u.product.unit_price || 0) * 1.15))} incl. GST
                  {u.productId === suggest ? ' · the closest fit' : ''}
                </span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function HeatpumpSystemWizard({ jobId, installSpec, products, onPick, onQuantityChange }) {
  const [answers, setAnswers] = useState({});
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [made, setMade] = useState(null);
  const quoteCtx = usePresenterQuote();
  const quoteTarget = useRef(null);
  const mounts = useMemo(() => installSpec?.mounts || [], [installSpec]);

  const setAnswer = useCallback((id, value) => {
    setMade(null);
    setAnswers(a => {
      const next = { ...a, [id]: value };
      if (id === 'cavity' && a.cavity !== value) { delete next.system; delete next.unit; delete next.zoning; delete next.zones; }
      if (id === 'system' && a.system !== value) { delete next.unit; delete next.zoning; delete next.zones; }
      if (id === 'zoning' && !value) delete next.zones;
      // Different rooms can want a different unit.
      if (['rooms', 'ceiling', 'insulation'].includes(id) && JSON.stringify(a[id]) !== JSON.stringify(value)) delete next.unit;
      return next;
    });
  }, []);

  // No roof cavity over 1.1m: multi-split is the one there is.
  const system = answers.cavity === false ? 'multi' : answers.system || null;
  const ducted = system === 'ducted';
  const anyM2 = (answers.rooms || []).some(r => r.unit !== 'm3');

  const sized = useMemo(() => {
    if (!system || !answers.rooms || (anyM2 && !answers.ceiling) || !answers.insulation) return null;
    const common = { rooms: answers.rooms, ceilingM: answers.ceiling, insulation: answers.insulation, mount: answers.mount, installSpec, products };
    return ducted
      ? priceDucted({ ...common, unitId: answers.unit, zoning: answers.zoning === true, zones: answers.zones, pipeMetres: answers.pipe })
      : priceMulti({ ...common, outdoorId: answers.unit, pipePerHeadM: answers.pipe });
  }, [system, ducted, anyM2, answers, installSpec, products]);

  const steps = useMemo(() => [
    {
      id: 'cavity', question: `Is the roof cavity over ${CAVITY_MIN_M}m high in the centre?`,
      hint: 'A ducted system lives in the roof, and needs the room to get in and put it there.',
      kind: 'choice', options: [
        { value: true, label: 'Yes', sub: 'Ducted or multi-split' },
        { value: false, label: 'No', sub: 'Multi-split' },
      ],
    },
    {
      id: 'system', when: a => a.cavity === true,
      question: 'Ducted or multi-split?', hint: 'Both suit a house with the roof space.',
      kind: 'choice', options: [
        { value: 'ducted', label: 'Whole-home ducted', sub: 'One unit in the roof, an outlet in each room, zoning if wanted' },
        { value: 'multi', label: 'Multi-split', sub: 'One outdoor unit, an indoor unit on the wall of each room' },
      ],
    },
    {
      id: 'rooms', question: 'Which rooms?',
      hint: 'Add each room and name it. Give its floor area in m², or its volume in m³ if you have it. Two rooms or more.',
      kind: 'custom', render: ({ value, set }) => <Rooms value={value} set={set} />,
    },
    {
      id: 'ceiling', when: a => (a.rooms || []).some(r => r.unit !== 'm3'),
      question: 'How high are the ceilings?', hint: 'It turns the floor areas into volumes, which is what decides the load.',
      kind: 'choice', options: CEILINGS.map(c => ({ ...c, node: <RoomGlyph heightM={c.value} /> })),
    },
    {
      id: 'insulation', question: 'How well does the house hold its heat?', hint: 'A draughty single-glazed house needs about a fifth more.',
      kind: 'choice', options: INSULATION.map(i => ({ value: i.value, label: i.label, sub: i.sub, node: <InsulationGlyph kind={i.value} /> })),
    },
    {
      id: 'unit', when: () => !!sized?.fits?.length && (!sized.short || !sized.short.length),
      question: ducted ? 'Which ducted unit?' : 'Which outdoor unit?',
      hint: sized ? `The rooms come to ${sized.loadKw}kW (${sized.rooms.map(r => `${r.name} ${r.loadKw}kW`).join(', ')}). These cover it.` : '',
      kind: 'custom', render: ({ value, set }) => <UnitPick fits={sized?.fits || []} value={value} set={set} suggest={sized?.fits?.[0]?.productId} />,
    },
    {
      id: 'zoning', when: () => ducted, question: 'Zoned?',
      hint: 'Zoning heats only the rooms in use, each zone on its own.',
      kind: 'choice', options: [
        { value: true, label: 'Yes, zoned', sub: 'A ZoneIQ kit for up to 4 or up to 10 zones' },
        { value: false, label: 'No', sub: 'One wall controller for the whole house' },
      ],
    },
    {
      id: 'zones', when: a => ducted && a.zoning === true, question: 'How many zones?',
      hint: 'Up to 4 takes the 4-zone kit; 5 to 10 the 10-zone kit.',
      kind: 'number', unit: 'zones', min: 2, max: 10, step: 1, placeholder: '',
    },
    {
      id: 'pipe', question: ducted ? 'How far from the indoor unit to the outdoor unit?' : 'How far is each indoor unit from the outdoor unit, on average?',
      hint: 'The refrigerant pipe run, in metres. Five metres if you are not sure.',
      kind: 'number', unit: 'm', min: 1, max: 50, step: 0.5, placeholder: '',
    },
    {
      id: 'mount', question: 'What will the outdoor unit be installed on?', hint: 'What it stands on or hangs off.',
      kind: 'choice', options: mounts.map(m => ({ value: m.key, label: m.label, sub: m.sub, node: <MountGlyph kind={m.key} /> })),
    },
  ], [ducted, mounts, sized]);

  const shown = visibleSteps(steps, answers);
  const done = reachedThrough(shown, answers) >= shown.length;
  const result = done ? sized : null;
  const total = result?.lines && !(ducted && answers.zoning === true && !result.kit) ? result : null;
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

  const roomRows = total ? total.rooms.map(r => ({
    label: r.name,
    value: `${r.unit === 'm3' ? `${r.size}m³` : `${r.size}m²`}: ${r.loadKw}kW${r.head ? `, ${r.head.product.name} (${r.head.heatKw}kW)` : ''}`,
  })) : [];
  const readBack = total ? (ducted ? [
    { label: 'Heating load', value: `${total.loadKw}kW over ${total.rooms.length} rooms` },
    ...roomRows,
    { label: 'Unit', value: `${total.unit.product.name} (${total.unit.heatKw}kW heating)` },
    { label: 'Outlets', value: `${total.outlets}, one a room, with ${total.lines.find(l => l.key === 'duct')?.qty}m of duct` },
    { label: 'Zoning', value: total.kit ? `${total.kit.zones} zones: ${total.kit.product.name}` : 'None, one wall controller' },
    { label: 'Labour', value: `${total.hours} hours` },
  ] : [
    { label: 'Heating load', value: `${total.loadKw}kW over ${total.rooms.length} rooms` },
    ...roomRows,
    { label: 'Outdoor unit', value: `${total.outdoor.product.name} (${total.outdoor.heatKw}kW, up to ${total.outdoor.maxHeads} indoor units)` },
    { label: 'Labour', value: `${total.hours} hours` },
  ]) : [];

  // Sized, but nothing on the Price List covers it.
  let waiting = null;
  const stuck = sized && (!sized.fits?.length || sized.short?.length);
  if (ducted && done && result?.lines && answers.zoning === true && !result.kit) {
    waiting = `No ZoneIQ kit for ${answers.zones} zones was found on the Price List. Pick it in Presenter Setup › Heat Pump Install Calculator › Ducted and multi-split.`;
  } else if (stuck && answers.insulation) {
    const result = sized;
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
