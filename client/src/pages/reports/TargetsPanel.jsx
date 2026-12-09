// What a month is supposed to be worth, set where the months are read.
//
// It lives on the Forecast rather than in Settings on purpose: these two
// numbers only mean anything beside the figures they judge, and a budget
// typed into a settings screen six tabs away is a budget nobody revisits when
// the months stop making sense.
//
// Both or neither. One on its own cannot colour anything — a target with no
// budget has no red, a budget with no target has no green — and the server
// refuses the pair for the same reason.
import { useState, useEffect } from 'react';
import api from '../../lib/api';
import { LIGHT_COLOURS, RED, AMBER, GREEN } from '../../lib/revenueLight';
import own from './Forecast.module.css';

const toDollars = cents => (cents == null ? '' : String(Math.round(cents / 100)));
const toCents = text => {
  const n = Number(String(text).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
};

const SWATCHES = [
  { key: RED, label: 'Behind budget' },
  { key: AMBER, label: 'Between the two' },
  { key: GREEN, label: 'Target or better' },
];

export default function TargetsPanel({ targets, onSaved }) {
  const [budget, setBudget] = useState('');
  const [target, setTarget] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  // Seeded from whatever came back, and re-seeded if it is saved elsewhere —
  // but never while somebody is part-way through typing into it.
  useEffect(() => {
    if (open) return;
    setBudget(toDollars(targets?.budget_cents));
    setTarget(toDollars(targets?.target_cents));
  }, [targets, open]);

  const isSet = targets?.budget_cents > 0 && targets?.target_cents > 0;

  async function save() {
    setBusy(true); setError('');
    const body = { budget_cents: toCents(budget), target_cents: toCents(target) };
    try {
      const { data } = await api.put('/settings/revenue-targets', body);
      onSaved?.(data);
      setOpen(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      setError(e.response?.data?.error || 'Those could not be saved.');
    } finally { setBusy(false); }
  }

  function clearBoth() {
    setBudget(''); setTarget('');
  }

  return (
    <div className={own.targets}>
      <div className={own.targetsHead}>
        <div>
          <h2 className={own.targetsTitle}>Monthly budget and target</h2>
          <p className={own.targetsSub}>
            What a month has to cover, and what a month worth having looks like.
            Excluding GST, the same as everything else here. These colour the
            revenue shown on the Schedule.
          </p>
        </div>
        <button type="button" className={own.targetsEdit}
          onClick={() => setOpen(o => !o)}>
          {open ? 'Close' : isSet ? 'Change' : 'Set them'}
        </button>
      </div>

      {!open && (
        isSet ? (
          <div className={own.targetsShown}>
            <div className={own.targetsFig}>
              <span>Budget</span>
              <strong>${(targets.budget_cents / 100).toLocaleString('en-NZ')}</strong>
              <em>a month</em>
            </div>
            <div className={own.targetsFig}>
              <span>Target</span>
              <strong>${(targets.target_cents / 100).toLocaleString('en-NZ')}</strong>
              <em>a month</em>
            </div>
            <div className={own.targetsKey}>
              {SWATCHES.map(s => (
                <span key={s.key} className={own.targetsKeyItem}>
                  <i style={{
                    background: LIGHT_COLOURS[s.key].border,
                  }} />
                  {s.label}
                </span>
              ))}
            </div>
            {saved && <span className={own.targetsSaved}>Saved</span>}
          </div>
        ) : (
          <p className={own.note}>
            Not set, so nothing is being judged against anything — the Schedule
            shows what is booked without saying whether it is enough.
          </p>
        )
      )}

      {open && (
        <div className={own.targetsForm}>
          <label>
            <span>Budget</span>
            <div className={own.targetsInput}>
              <i>$</i>
              <input
                inputMode="numeric"
                value={budget}
                onChange={e => setBudget(e.target.value)}
                placeholder="60000"
                disabled={busy}
              />
              <em>a month, excl. GST</em>
            </div>
          </label>
          <label>
            <span>Target</span>
            <div className={own.targetsInput}>
              <i>$</i>
              <input
                inputMode="numeric"
                value={target}
                onChange={e => setTarget(e.target.value)}
                placeholder="85000"
                disabled={busy}
              />
              <em>a month, excl. GST</em>
            </div>
          </label>
          <div className={own.targetsActions}>
            <button type="button" className={own.targetsSave} onClick={save} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className={own.targetsClear} onClick={clearBoth} disabled={busy}>
              Clear both
            </button>
          </div>
          {error && <p className={own.targetsErr}>{error}</p>}
          <p className={own.note}>
            A week or a day on the Schedule is judged against its share of the
            month, worked out across that month’s working days — weekdays, less
            the public holidays and anything the yard is shut for, which is set
            just below. The monthly figure itself stays whole for a short month,
            so a December with half its days gone has each remaining day
            carrying twice the weight. Weekends, holidays and shutdown days
            carry no budget at all, so work booked on one is revenue with
            nothing against it rather than a day that is always behind.
          </p>
        </div>
      )}
    </div>
  );
}
