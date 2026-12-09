// How many days a month actually has to earn in.
//
// December 2026 has 23 weekdays and about half that many working days once
// Christmas and the shutdown are out, which is why a December judged on
// weekdays reads as a bad month rather than a short one.
//
// The monthly budget does not shrink to match — rent and wages do not shut
// down for Christmas — so what this changes is the weight of a day. Thirteen
// working days carrying a whole month means a day in December is worth more
// than a day in March, and the Schedule says so.
//
// The panel shows its working rather than asserting a number: the weekdays it
// started from, every holiday by name, and the days the yard said it was
// shut. A count nobody can check is a count nobody will trust the first time
// it disagrees with them.
import { useState, useMemo } from 'react';
import api from '../../lib/api';
import { monthShape } from '../../lib/revenueLight';
import { MATARIKI_LAST_YEAR } from '../../lib/nzHolidays';
import own from './Forecast.module.css';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

const shortDay = key => {
  const [, m, d] = key.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1].slice(0, 3)}`;
};

const spanLabel = c => (c.from === c.to
  ? shortDay(c.from)
  : `${shortDay(c.from)} – ${shortDay(c.to)}`);

// Every month the window touches, so the table matches the report above it.
function monthsBetween(from, to) {
  if (!from || !to) return [];
  const out = [];
  const d = new Date(from + 'T00:00:00');
  const last = new Date(to + 'T00:00:00');
  d.setDate(1);
  for (let i = 0; d <= last && i < 60; i++) {
    out.push({ year: d.getFullYear(), month0: d.getMonth() });
    d.setMonth(d.getMonth() + 1);
  }
  return out;
}

const todayStr = () => new Date().toISOString().slice(0, 10);

export default function WorkingDaysPanel({ from, to, closures, onSaved }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const months = useMemo(() => monthsBetween(from, to), [from, to]);
  const rows = useMemo(
    () => months.map(m => ({ ...m, ...monthShape(m.year, m.month0, closures) })),
    [months, closures]);

  // Flagged rather than guessed. Matariki follows the lunar calendar and is
  // set in law year by year, so a month past the end of the schedule is one
  // working day out and had better say so.
  const pastMatariki = rows.some(r => r.year > MATARIKI_LAST_YEAR);

  async function save(next) {
    setBusy(true); setError('');
    try {
      const { data } = await api.put('/settings/business-closures', next);
      onSaved?.(data);
      setAdding(null);
    } catch (e) {
      setError(e.response?.data?.error || 'That could not be saved.');
    } finally { setBusy(false); }
  }

  function addClosure() {
    if (!adding?.from || !adding?.to) {
      setError('A shutdown needs a first and a last day.');
      return;
    }
    if (adding.to < adding.from) {
      setError('The last day is before the first one.');
      return;
    }
    save([...(closures || []), { ...adding, id: 'c' + Date.now() }]);
  }

  function removeClosure(id) {
    save((closures || []).filter(c => c.id !== id));
  }

  return (
    <div className={own.targets}>
      <div className={own.targetsHead}>
        <div>
          <h2 className={own.targetsTitle}>Working days</h2>
          <p className={own.targetsSub}>
            What each month has to earn in, once the public holidays and
            anything the yard is shut for are out. The monthly budget stays
            whole — a short month is a month under pressure, not one let off —
            so fewer days means each one carries more of it.
          </p>
        </div>
        <button type="button" className={own.targetsEdit} onClick={() => setOpen(o => !o)}>
          {open ? 'Close' : 'Shutdowns'}
        </button>
      </div>

      {rows.length > 0 && (
        <div className={own.wdTable}>
          <div className={own.wdHead}>
            <div>Month</div>
            <div className={own.num}>Weekdays</div>
            <div className={own.num}>Holidays</div>
            <div className={own.num}>Shut</div>
            <div className={own.num}>Working days</div>
            <div>What comes off</div>
          </div>
          {rows.map(r => (
            <div key={`${r.year}-${r.month0}`} className={own.wdRow}>
              <div className={own.wdMonth}>{MONTHS[r.month0]} {r.year}</div>
              <div className={own.num}>{r.weekdays}</div>
              <div className={own.num}>{r.holidays || '—'}</div>
              <div className={own.num}>{r.shut || '—'}</div>
              <div className={own.num}><strong>{r.working}</strong></div>
              <div className={own.wdNames}>
                {r.names.length === 0 && r.shut === 0
                  ? <span className={own.wdNothing}>Nothing — a full month</span>
                  : r.names.map(n => (
                    <span key={n.key} className={own.wdChip} title={shortDay(n.key)}>
                      {n.name}
                    </span>
                  ))}
                {r.shut > 0 && (
                  <span className={`${own.wdChip} ${own.wdChipShut}`}>
                    Shut · {r.shut} {r.shut === 1 ? 'day' : 'days'}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {pastMatariki && (
        <p className={own.note}>
          Matariki follows the lunar calendar and is set in law year by year
          rather than by a rule, and the schedule runs out after {MATARIKI_LAST_YEAR}.
          Any month beyond that is counted without it rather than with a date
          invented here.
        </p>
      )}

      {open && (
        <div className={own.wdClosures}>
          <h3 className={own.wdClosuresTitle}>When the yard is shut</h3>
          <p className={own.note} style={{ padding: 0, marginBottom: 10 }}>
            The fortnight over Christmas, the day everyone is at a funeral, the
            week the yard is being re-concreted. Public holidays are already
            counted — these are the rest.
          </p>

          {(closures || []).length === 0
            ? <p className={own.note} style={{ padding: 0 }}>None set.</p>
            : (closures || []).map(c => (
              <div key={c.id} className={own.wdClosure}>
                <strong>{spanLabel(c)}</strong>
                <span>{c.note || 'Closed'}</span>
                <button type="button" onClick={() => removeClosure(c.id)} disabled={busy}
                  title="Remove this shutdown">×</button>
              </div>
            ))}

          {adding ? (
            <div className={own.wdAdd}>
              <label>
                <span>First day</span>
                <input type="date" value={adding.from}
                  onChange={e => setAdding(a => ({ ...a, from: e.target.value }))} />
              </label>
              <label>
                <span>Last day</span>
                <input type="date" value={adding.to}
                  onChange={e => setAdding(a => ({ ...a, to: e.target.value }))} />
              </label>
              <label className={own.wdAddNote}>
                <span>What for</span>
                <input type="text" value={adding.note} maxLength={120}
                  placeholder="Christmas shutdown"
                  onChange={e => setAdding(a => ({ ...a, note: e.target.value }))} />
              </label>
              <div className={own.targetsActions}>
                <button type="button" className={own.targetsSave} onClick={addClosure} disabled={busy}>
                  {busy ? 'Saving…' : 'Add'}
                </button>
                <button type="button" className={own.targetsClear} onClick={() => { setAdding(null); setError(''); }}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className={own.targetsEdit}
              onClick={() => { setError(''); setAdding({ from: todayStr(), to: todayStr(), note: '' }); }}>
              Add a shutdown
            </button>
          )}

          {error && <p className={own.targetsErr}>{error}</p>}
        </div>
      )}
    </div>
  );
}
