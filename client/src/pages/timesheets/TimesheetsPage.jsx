import { useState, useEffect, useRef, useCallback, Fragment } from 'react';
import { Link } from 'react-router-dom';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { isAdmin as isAdminRole, mayDelete } from '../../lib/permissions';
import { formatJobNumber } from '../../lib/formatJobNumber';
import { toLocalDateStr } from '../../lib/date';
import { htmlToText } from '../../lib/richText';
import { isBillable } from '../../lib/billing';
import { axisWindow, hourMarks, packLanes, pctFor, fmtHourMark, fmtTimeAmPm, hasOverlap, needsApproval, approvalNote } from '../../lib/timeline';
import OutsideScheduleDialog from '../../components/time/OutsideScheduleDialog';
import styles from './Timesheets.module.css';
import { overlayClose } from '../../lib/overlayClose';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// The four teams the Schedule already sorts people into, reused here rather
// than invented again: somebody who was put in Sales on their diary is in
// Sales here too, and there is one place to change it.
const TEAMS = [
  { key: 'admin', label: 'Admin' },
  { key: 'sales', label: 'Sales' },
  { key: 'operations', label: 'Operations' },
  { key: 'subcontractor', label: 'Subcontractors' },
];

// A person can be in more than one — the same person does sales and runs jobs
// — so this is a list, not a label. Anyone whose diaries were never filled in
// falls back to the mapping the diaries were first built from, so a new
// account turns up under its role rather than under nothing at all.
function teamsOf(u) {
  if (Array.isArray(u.diaries) && u.diaries.length) return u.diaries;
  switch (u.role) {
    case 'admin': return ['admin'];
    case 'sales': return ['sales'];
    case 'operations': case 'office': return ['operations'];
    case 'subcontractor': case 'field_tech': return ['subcontractor'];
    default: return [];
  }
}

const EVERYONE = { team: 'all', ids: [] };

// What was being looked at last time. Stored per person, like the week above
// it: two admins sharing a machine should not inherit each other's view.
function readFilter(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || 'null');
    if (!raw || typeof raw !== 'object') return EVERYONE;
    const ids = Array.isArray(raw.ids) ? raw.ids.filter(x => typeof x === 'string') : [];
    const team = TEAMS.some(t => t.key === raw.team) ? raw.team : 'all';
    return { team, ids };
  } catch { return EVERYONE; }
}

function fmtHours(h) {
  if (!h || parseFloat(h) === 0) return '';
  const total = parseFloat(h);
  const hrs = Math.floor(total);
  const mins = Math.round((total - hrs) * 60);
  return mins > 0 ? `${hrs}:${String(mins).padStart(2, '0')}` : `${hrs}:00`;
}

function weekStart(date) {
  const d = date ? new Date(date) : new Date();
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  d.setDate(diff);
  return toLocalDateStr(d);
}
function addDays(dateStr, n) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + n);
  return toLocalDateStr(d);
}
function weekLabel(from) {
  const to = addDays(from, 6);
  const f = new Date(from), t = new Date(to);
  const fmt = d => d.toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' });
  return `${f.toLocaleDateString('en-NZ', { day: 'numeric', month: 'long' })} – ${fmt(t)}`;
}

// ISO timestamp -> local "HH:MM" for a <input type="time">
function toHHMM(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// "HH:MM" + a date string -> full ISO timestamp for the backend
function toIso(date, hhmm) {
  if (!hhmm) return null;
  return new Date(`${date}T${hhmm}:00`).toISOString();
}

// Job # — Customer — Site address, for the searchable job picker
function jobLabel(j) {
  if (!j) return '';
  return [formatJobNumber(j) || j.title, j.customer_name, j.site_address].filter(Boolean).join(' — ');
}

// Search/pick-a-job combobox — filters the pre-loaded job list as you type
function JobPicker({ jobs, value, onChange, allowNone = true }) {
  const selectedJob = jobs.find(j => j.id === value);
  const [query, setQuery] = useState(jobLabel(selectedJob));
  const [open, setOpen] = useState(false);

  // Keep the input text in sync if the selected job changes from outside
  useEffect(() => { setQuery(jobLabel(jobs.find(j => j.id === value))); }, [value, jobs]);

  const q = query.trim().toLowerCase();
  const matches = q
    ? jobs.filter(j => jobLabel(j).toLowerCase().includes(q)).slice(0, 50)
    : jobs.slice(0, 50);

  function pick(job) {
    onChange(job?.id || '');
    setQuery(jobLabel(job));
    setOpen(false);
  }

  return (
    <div className={styles.jobPicker}>
      <input
        value={query}
        placeholder="Search by job #, customer, or site address…"
        onFocus={() => setOpen(true)}
        onChange={e => { setQuery(e.target.value); setOpen(true); }}
        onBlur={() => setTimeout(() => {
          setOpen(false);
          setQuery(jobLabel(jobs.find(j => j.id === value)));
        }, 150)}
      />
      {open && (
        <div className={styles.jobDropdown}>
          {/* Only where the rate allows it. Leaving this on the list while
              the form refuses to save without a job is an invitation to a
              dead end. */}
          {allowNone && (
            <div className={styles.jobOption} onMouseDown={() => pick(null)}>
              <span className={styles.jobOptionMuted}>No job / general</span>
            </div>
          )}
          {matches.length === 0 && <div className={styles.jobOptionEmpty}>No jobs match "{query}"</div>}
          {matches.map(j => (
            <div key={j.id} className={styles.jobOption} onMouseDown={() => pick(j)}>
              <span className={styles.jobOptionNumber}>{formatJobNumber(j) || j.title}</span>
              <span className={styles.jobOptionMeta}>{[j.customer_name, j.site_address].filter(Boolean).join(' — ')}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Rates that may be logged with no job on them — travel between sites, yard
// time, leave. Everything else is work done for somebody, and belongs on
// their job. The server decides the same thing again; this is only so the
// form can say so before it is submitted.
function jobFreeRate(rates, id) {
  if (!id) return false;
  return (rates || []).find(r => r.id === id)?.requires_job === false;
}

function EntryModal({ entry, prefillUser, prefillDate, jobs, users, billingRates, currentUser, onSave, onClose }) {
  const isAdmin = isAdminRole(currentUser.role);
  // Office and admin fix other people's mistakes, which means reaching the
  // days those mistakes are on. Everybody else logs today.
  const canBackdate = isAdmin || currentUser.role === 'office';
  const today = toLocalDateStr();
  const [form, setForm] = useState({
    job_id: entry?.job_id || '',
    user_id: entry?.user_id || prefillUser || currentUser.id,
    date: entry?.date?.slice(0, 10) || prefillDate || toLocalDateStr(),
    hours: entry?.hours || '',
    description: entry?.description || '',
    start_time: toHHMM(entry?.start_time),
    end_time: toHHMM(entry?.end_time),
    billing_rate_id: entry?.billing_rate_id || '',
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  // What the diary makes of it, asked before anything is written. Holding
  // the answer here is what lets Cancel mean cancel: no entry, no email.
  const [warning, setWarning] = useState('');
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  // Recompute Hours whenever the user amends Start/Finish time (both set).
  // Skips the very first run so opening the modal doesn't clobber a
  // prefilled/manually-set Hours value before anything's actually changed.
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) { mountedRef.current = true; return; }
    if (!form.start_time || !form.end_time) return;
    const [sh, sm] = form.start_time.split(':').map(Number);
    const [eh, em] = form.end_time.split(':').map(Number);
    const mins = (eh * 60 + em) - (sh * 60 + sm);
    if (mins <= 0) return;
    set('hours', String(Math.max(0.25, Math.round(mins / 15) * 0.25)));
  }, [form.start_time, form.end_time]);

  async function save(e) {
    e.preventDefault();
    if (!form.hours || parseFloat(form.hours) <= 0) return setErr('Hours must be greater than 0');
    // Hours belong to a job. The server decides which rates are exempt — this
    // only saves a round trip on the ordinary case.
    if (!form.job_id && !jobFreeRate(billingRates, form.billing_rate_id)) {
      return setErr('Pick the job these hours were worked on.');
    }
    await send(false);
  }

  // acknowledged says the person has read the warning and wants it recorded
  // anyway. Until then the server writes nothing and emails nobody, so this
  // is the same request twice rather than a save and an undo.
  async function send(acknowledged, scheduleReason) {
    setSaving(true); setErr('');
    try {
      const payload = {
        ...form,
        start_time: toIso(form.date, form.start_time),
        end_time: toIso(form.date, form.end_time),
        acknowledged,
        schedule_reason: scheduleReason || undefined,
      };
      const { data } = entry
        ? await api.put(`/timesheets/${entry.id}`, payload)
        : await api.post('/timesheets', payload);
      setWarning('');
      onSave(data);
    } catch (e) {
      const body = e.response?.data;
      if (body?.needs_confirmation) { setWarning(body.warning); setSaving(false); return; }
      setErr(body?.error || 'Save failed');
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!confirm('Delete this time entry? This cannot be undone.')) return;
    setSaving(true); setErr('');
    try {
      await api.delete(`/timesheets/${entry.id}`);
      onSave();
    } catch (e) { setErr(e.response?.data?.error || 'Delete failed'); setSaving(false); }
  }

  // What to call the job on the Open Job button. The picker's list is capped
  // at 500, so an entry sitting on an older job may not be in it — and the
  // entry itself carries the number, which is what the list view shows. Last
  // resort is the plain word, since the link works off the id either way.
  const jobBadge = formatJobNumber(jobs.find(j => j.id === form.job_id))
    || (entry?.job_id === form.job_id ? formatJobNumber(entry) : '')
    || 'Job';

  return (
    <div className={styles.overlay} {...overlayClose(onClose)}>
      {/* Over the form, not instead of it — cancelling leaves them looking at
          the entry they were making, with the job still there to change. */}
      {warning && (
        <OutsideScheduleDialog
          warning={warning}
          busy={saving}
          onCancel={() => { setWarning(''); setSaving(false); }}
          onConfirm={reason => send(true, reason)}
        />
      )}
      <div className={styles.modal}>
        <div className={styles.modalHeader}>
          <h2>{entry ? 'Edit Time Entry' : 'Log Time'}</h2>
          <button className={styles.closeBtn} onClick={onClose}>✕</button>
        </div>
        <form onSubmit={save} className={styles.modalBody}>
          {err && <div className={styles.error}>{err}</div>}

          <div className={styles.formGrid}>
            {isAdmin && (
              <div className={styles.field}>
                <label>Team Member</label>
                <select value={form.user_id} onChange={e => set('user_id', e.target.value)}>
                  {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
            )}
            <div className={styles.field}>
              <label>Date</label>
              {/* Hours typed in days later are hours remembered rather than
                  recorded, and they are what turn up on a job after it has
                  been invoiced. The office can still put them anywhere. */}
              <input type="date" value={form.date}
                disabled={!canBackdate}
                min={canBackdate ? undefined : today}
                max={canBackdate ? undefined : today}
                onChange={e => set('date', e.target.value)} />
              {!canBackdate && (
                <span className={styles.fieldHint}>
                  Time is logged for today. Ask the office to add hours for another day.
                </span>
              )}
            </div>
            <div className={styles.field}>
              <label>Hours</label>
              <input type="number" min="0.25" max="24" step="0.25" value={form.hours}
                onChange={e => set('hours', e.target.value)} placeholder="e.g. 4.5" />
            </div>
            <div className={styles.field}>
              <label>Start Time (optional)</label>
              <input type="time" value={form.start_time} onChange={e => set('start_time', e.target.value)} />
            </div>
            <div className={styles.field}>
              <label>Finish Time (optional)</label>
              <input type="time" value={form.end_time} onChange={e => set('end_time', e.target.value)} />
            </div>
            <div className={styles.field} style={{ gridColumn: '1/-1' }}>
              <label>Job</label>
              <JobPicker jobs={jobs} value={form.job_id} onChange={v => set('job_id', v)}
                allowNone={jobFreeRate(billingRates, form.billing_rate_id)} />
              {/* Checking an entry against the job it is on usually means
                  opening the job. In a new tab, because this form is half
                  filled in by the time anybody wants to look — navigating
                  away in this one would throw the entry away. */}
              {form.job_id && (
                <a className={styles.openJobBtn} href={`/jobs/${form.job_id}`}
                  target="_blank" rel="noopener noreferrer">
                  Open {jobBadge} ↗
                </a>
              )}
              {!form.job_id && !jobFreeRate(billingRates, form.billing_rate_id) && (
                <span className={styles.fieldHint}>
                  Labour belongs to a job. Travel, yard time and leave can be logged
                  without one by picking the billing rate set up for it.
                </span>
              )}
            </div>
            <div className={styles.field} style={{ gridColumn: '1/-1' }}>
              <label>Billing Rate (optional)</label>
              <select value={form.billing_rate_id} onChange={e => set('billing_rate_id', e.target.value)}>
                <option value="">— Select —</option>
                {billingRates.map(r => (
                  <option key={r.id} value={r.id}>
                    {r.label}{parseFloat(r.rate) > 0 ? '' : ' — non-billable'}
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.field} style={{ gridColumn: '1/-1' }}>
              <label>Description</label>
              <textarea rows={3} value={form.description} onChange={e => set('description', e.target.value)}
                placeholder="What work was done?" />
            </div>
          </div>
          <div className={styles.modalFooter}>
            {entry && mayDelete(currentUser) && (
              <button type="button" className={styles.btnDanger} onClick={handleDelete} disabled={saving}
                style={{ marginRight: 'auto' }}>Delete</button>
            )}
            <button type="button" className={styles.btnSecondary} onClick={onClose}>Cancel</button>
            <button type="submit" className={styles.btnPrimary} disabled={saving}>
              {saving ? 'Saving…' : 'Save Entry'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// One person's week, a row per day, entries laid along a shared hour axis so
// the day reads as a single line and anything double-booked is impossible to
// miss. The same layout the job's Time tab uses, turned the other way up:
// there it is one row per person for one day, here one row per day for one
// person.
function WeekTimeline({ dates, dayLabels, entries, billingRates, onEntryClick, formatJob }) {
  // One axis for the whole week, so a bar on Monday is the same width as the
  // same number of hours on Friday.
  const win = axisWindow(entries);
  const pct = pctFor(win);
  const marks = hourMarks(win);

  return (
    <div className={styles.weekTimeline}>
      {dates.map((d, i) => {
        const dayEntries = entries.filter(e => e.date?.slice(0, 10) === d);
        const { lanes, clashing, untimed } = packLanes(dayEntries);
        const dayHours = dayEntries.reduce((s, e) => s + parseFloat(e.hours || 0), 0);
        return (
          <div key={d} className={styles.tlDayRow}>
            <div className={styles.tlDayLabel}>
              <span className={styles.tlDayName}>
                {dayLabels[i]} {new Date(d).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })}
              </span>
              <span className={styles.tlDayHours}>{dayHours > 0 ? fmtHours(dayHours) : '—'}</span>
              {clashing.size > 0 && (
                <span className={styles.tlClashFlag} title="Overlapping entries on this day">⚠ overlap</span>
              )}
              {/* Hours the diary did not expect, flagged the same way an
                  overlap is, because they are the same kind of problem: one
                  somebody has to settle before the job is invoiced. */}
              {dayEntries.some(needsApproval) && (
                <span className={styles.tlClashFlag}
                  title="Logged outside the booking and not approved by the office yet">
                  ⚠ outside diary
                </span>
              )}
            </div>
            <div className={styles.tlTrack}>
              {marks.map(h => (
                <span key={h} className={styles.tlGridLine} style={{ left: `${pct(h * 60)}%` }} />
              ))}
              {lanes.length === 0 && untimed.length === 0 && <div className={styles.tlEmptyLane} />}
              {lanes.map((lane, li) => (
                <div key={li} className={styles.tlLane}>
                  {lane.map(({ entry: e, start, end }) => {
                    const left = Math.max(0, pct(start));
                    const width = Math.max(pct(end) - pct(start), 2.5);
                    // A quarter-hour bar has no room for a label — truncated
                    // text is just noise, so short bars carry their colour
                    // alone and the detail stays on the tooltip.
                    const tiny = width < 6;
                    return (
                      <div key={e.id}
                        className={[
                          styles.tlBar,
                          isBillable(e, billingRates) ? styles.entryPillBillable : styles.entryPillNonBillable,
                          clashing.has(e.id) || needsApproval(e) ? styles.tlBarClash : '',
                        ].filter(Boolean).join(' ')}
                        style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }}
                        onClick={() => onEntryClick(e)}
                        title={[
                          `${fmtTimeAmPm(e.start_time)} – ${fmtTimeAmPm(e.end_time)} (${fmtHours(e.hours)})`,
                          formatJob(e),
                          e.description || '',
                          clashing.has(e.id) ? 'Overlaps another entry on this day' : '',
                          approvalNote(e) || '',
                        ].filter(Boolean).join('\n')}>
                        {!tiny && <>
                          <span className={styles.tlBarJob}>{formatJob(e)}</span>
                          <span className={styles.tlBarTime}>{fmtTimeAmPm(e.start_time)} - {fmtTimeAmPm(e.end_time)}</span>
                        </>}
                      </div>
                    );
                  })}
                </div>
              ))}
              {/* Entries logged as a number of hours with no start or finish
                  can't sit anywhere honest on the axis — left where they are,
                  a chip under the first tick reads as if it happened then. */}
              {untimed.length > 0 && (
                <div className={styles.tlUntimedRow}>
                  <span className={styles.tlUntimedLabel}>No times logged</span>
                  {untimed.map(e => (
                    <span key={e.id}
                      className={[
                        styles.tlUntimedChip,
                        isBillable(e, billingRates) ? styles.entryPillBillable : styles.entryPillNonBillable,
                        needsApproval(e) ? styles.tlBarClash : '',
                      ].filter(Boolean).join(' ')}
                      onClick={() => onEntryClick(e)}
                      title={[e.description || '', approvalNote(e) || ''].filter(Boolean).join('\n')}>
                      {formatJob(e)} · {fmtHours(e.hours)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })}
      <div className={styles.tlAxisRow}>
        <div className={styles.tlDayLabel} />
        <div className={styles.tlAxis}>
          {marks.map(h => <span key={h} style={{ left: `${pct(h * 60)}%` }}>{fmtHourMark(h % 24)}</span>)}
        </div>
      </div>
    </div>
  );
}

function exportCsv(entries, from, to) {
  const headers = ['Date', 'Team Member', 'Job', 'Hours', 'Description'];
  const rows = entries.map(e => [
    `"${e.date?.slice(0,10)}"`, `"${e.user_name || ''}"`,
    `"${e.job_title ? `${formatJobNumber(e)} ${htmlToText(e.job_title)}` : ''}"`,
    e.hours, `"${(e.description || '').replace(/"/g, '""')}"`,
  ].join(','));
  const csv = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `timesheets-${from}-${to}.csv`; a.click();
}

export default function TimesheetsPage() {
  const { user } = useAuth();
  const isAdmin = isAdminRole(user.role);
  // The week stays where it was left, per user, the way the Schedule tab keeps
  // its date — chasing an approval across a couple of refreshes should not
  // land you back on this week each time. The Today button is still there.
  const weekKey = user ? `timesheets_week_${user.id}` : 'timesheets_week';
  const [weekFrom, setWeekFrom] = useState(() => {
    const saved = localStorage.getItem(weekKey);
    // Only a Monday is a week here. Anything else stored under this key — an
    // older format, a hand-edited one — is ignored rather than shifting every
    // column of the grid off its day.
    return saved && weekStart(saved) === saved ? saved : weekStart();
  });
  // Who the grid is showing. A picked list of people wins over a team, because
  // picking somebody by name is the more specific thing to have asked for.
  const filterKey = user ? `timesheets_filter_${user.id}` : 'timesheets_filter';
  const [filter, setFilter] = useState(() => readFilter(filterKey));
  const [peopleOpen, setPeopleOpen] = useState(false);
  useEffect(() => {
    try { localStorage.setItem(filterKey, JSON.stringify(filter)); } catch { /* a full or blocked store is not worth an error here */ }
  }, [filterKey, filter]);

  const [entries, setEntries] = useState([]);
  const [users, setUsers] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [billingRates, setBillingRates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null); // null | { entry?, prefillUser?, prefillDate? }
  const [listView, setListView] = useState(false);
  const [expandedUser, setExpandedUser] = useState(null);

  // The grid can be wider than the screen. An expanded person's timeline is
  // pinned to the left edge of the scroll container rather than to the table,
  // so scrolling across to Friday does not carry their week off the screen —
  // which needs the container's width in CSS, hence the measurement.
  // A callback ref rather than useRef + effect: the grid is not in the tree on
  // the first render (the page is still loading), so an effect reading a plain
  // ref would find nothing and never run again.
  const [gridWidth, setGridWidth] = useState(0);
  const observerRef = useRef(null);
  const gridElRef = useRef(null);
  const measureGrid = useCallback(() => {
    if (gridElRef.current) setGridWidth(gridElRef.current.clientWidth);
  }, []);
  const gridWrapRef = useCallback(el => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    gridElRef.current = el;
    if (!el) return;
    setGridWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    observerRef.current = new ResizeObserver(() => setGridWidth(el.clientWidth));
    observerRef.current.observe(el);
  }, []);
  // The observer covers the container changing; the window listener covers the
  // window itself changing, which does not always reach the observer. Between
  // them the panel is never left at a width the screen has since outgrown.
  useEffect(() => {
    window.addEventListener('resize', measureGrid);
    return () => {
      window.removeEventListener('resize', measureGrid);
      observerRef.current?.disconnect();
    };
  }, [measureGrid]);

  const weekDates = Array.from({ length: 7 }, (_, i) => addDays(weekFrom, i));

  useEffect(() => {
    const init = async () => {
      const [jRes, uRes] = await Promise.all([
        api.get('/jobs', { params: { limit: 500 } }),
        isAdmin ? api.get('/users') : Promise.resolve({ data: [] }),
      ]);
      setJobs(jRes.data?.jobs || jRes.data || []);
      setUsers(uRes.data);
    };
    init();
    api.get('/settings/billing-rates/available').then(r => setBillingRates(r.data)).catch(() => {});
  }, []);

  useEffect(() => { load(); }, [weekFrom]);
  useEffect(() => { localStorage.setItem(weekKey, weekFrom); }, [weekFrom, weekKey]);

  async function load() {
    setLoading(true);
    try {
      const { data } = await api.get('/timesheets', { params: { from: weekFrom, to: addDays(weekFrom, 6) } });
      setEntries(data);
    } finally { setLoading(false); }
  }

  function onSaved() { load(); setModal(null); }
  async function deleteEntry(e) {
    if (!confirm('Delete this time entry?')) return;
    await api.delete(`/timesheets/${e.id}`);
    load();
  }

  function shiftWeek(n) { setWeekFrom(w => addDays(w, n * 7)); }

  // Everyone who could have a row: the people still working here. A closed
  // account is not a team member, and a grid of them is mostly blank rows
  // somebody has to read past every week.
  //
  // If the roster could not be fetched, the week's own entries stand in, so
  // the grid shows the hours rather than nothing at all.
  const activeStaff = users.length > 0
    ? users.filter(u => u.is_active !== false)
    : [...new Map(entries.map(e => [e.user_id, { id: e.user_id, name: e.user_name }])).values()];

  // And of those, the ones being looked at.
  const staffList = !isAdmin
    ? [user]
    : filter.ids.length
      ? activeStaff.filter(u => filter.ids.includes(u.id))
      : filter.team === 'all'
        ? activeStaff
        : activeStaff.filter(u => teamsOf(u).includes(filter.team));

  // Hours belonging to somebody the filter is hiding. Worth saying out loud:
  // a week total that does not match the grid is otherwise a mystery.
  const shownIds = new Set(staffList.map(u => u.id));
  const hiddenPeople = isAdmin
    ? new Set(entries.filter(e => e.user_id && !shownIds.has(e.user_id)).map(e => e.user_id)).size
    : 0;

  function hoursForUserDay(userId, dateStr) {
    return entries.filter(e => e.user_id === userId && e.date?.slice(0, 10) === dateStr)
      .reduce((s, e) => s + parseFloat(e.hours || 0), 0);
  }
  function weekTotalForUser(userId) {
    return entries.filter(e => e.user_id === userId).reduce((s, e) => s + parseFloat(e.hours || 0), 0);
  }
  function billableTotalForUser(userId) {
    return entries.filter(e => e.user_id === userId && isBillable(e, billingRates)).reduce((s, e) => s + parseFloat(e.hours || 0), 0);
  }
  function initials(name) {
    return (name || '').split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
  }

  const AVATAR_COLOURS = ['#1e40af','#7c3aed','#0891b2','#d97706','#dc2626','#16a34a','#9333ea','#0f766e'];
  function avatarColour(userId) {
    const idx = staffList.findIndex(u => u.id === userId);
    return AVATAR_COLOURS[idx % AVATAR_COLOURS.length];
  }

  // The week as it is being looked at. A heading that counts people the grid
  // is not showing is a number nobody can reconcile, and the list view and the
  // CSV are the same week by the same reckoning.
  const shownEntries = isAdmin ? entries.filter(e => shownIds.has(e.user_id)) : entries;
  const grandTotal = shownEntries.reduce((s, e) => s + parseFloat(e.hours || 0), 0);
  const billableTotal = shownEntries.filter(e => isBillable(e, billingRates)).reduce((s, e) => s + parseFloat(e.hours || 0), 0);

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.pageTitle}>Timesheets</h1>
          <p className={styles.pageSubtitle}>{fmtHours(grandTotal) || '0:00'} logged · {fmtHours(billableTotal) || '0:00'} billable</p>
        </div>
        <div className={styles.headerActions}>
          <button className={styles.btnSecondary} onClick={() => setListView(v => !v)}>
            {listView ? '⊞ Grid View' : '☰ List View'}
          </button>
          <button className={styles.btnSecondary} onClick={() => exportCsv(shownEntries, weekFrom, addDays(weekFrom, 6))}>⬇ Export CSV</button>
          {(isAdmin || user.role === 'office') && (
            <Link to={`/timesheets/payroll?week=${weekFrom}`} className={styles.btnSecondary} style={{ textDecoration: 'none' }}>
              Payroll / Smartly
            </Link>
          )}
          {isAdmin && (
            <Link to={`/timesheets/pay-summary?week=${weekFrom}`} className={styles.btnSecondary} style={{ textDecoration: 'none' }}>
              Pay summary
            </Link>
          )}
          <button className={styles.btnPrimary} onClick={() => setModal({})}>+ Log Time</button>
        </div>
      </div>

      {/* Week navigation */}
      <div className={styles.weekNav}>
        <button className={styles.weekBtn} onClick={() => shiftWeek(-1)}>‹</button>
        <span className={styles.weekLabel}>{weekLabel(weekFrom)}</span>
        <button className={styles.weekBtn} onClick={() => shiftWeek(1)}>›</button>
        <button className={styles.todayBtn} onClick={() => setWeekFrom(weekStart())}>Today</button>
      </div>

      {/* Who the week is being read for. Admin only: everybody else has one
          timesheet to look at and it is their own. */}
      {isAdmin && (
        <div className={styles.filterBar}>
          <span className={styles.filterLabel}>Showing</span>
          {[{ key: 'all', label: 'Everyone' }, ...TEAMS].map(t => {
            const on = !filter.ids.length && filter.team === t.key;
            return (
              <button key={t.key} type="button"
                className={on ? styles.filterChipOn : styles.filterChip}
                onClick={() => setFilter({ team: t.key, ids: [] })}>
                {t.label}
              </button>
            );
          })}

          <div className={styles.peopleWrap}>
            <button type="button"
              className={filter.ids.length ? styles.filterChipOn : styles.filterChip}
              onClick={() => setPeopleOpen(o => !o)}>
              {filter.ids.length === 1
                ? activeStaff.find(u => u.id === filter.ids[0])?.name || '1 person'
                : filter.ids.length
                  ? `${filter.ids.length} people`
                  : 'Pick people'} ▾
            </button>
            {peopleOpen && (
              <>
                <div className={styles.peopleScrim} onClick={() => setPeopleOpen(false)} />
                <div className={styles.peopleMenu}>
                  {activeStaff.length === 0 && <div className={styles.peopleEmpty}>Nobody to show.</div>}
                  {activeStaff.map(u => (
                    <label key={u.id} className={styles.peopleRow}>
                      <input type="checkbox" checked={filter.ids.includes(u.id)}
                        onChange={e => setFilter(f => ({
                          team: f.team,
                          ids: e.target.checked
                            ? [...f.ids, u.id]
                            : f.ids.filter(x => x !== u.id),
                        }))} />
                      {u.name}
                    </label>
                  ))}
                  {filter.ids.length > 0 && (
                    <button type="button" className={styles.peopleClear}
                      onClick={() => setFilter(f => ({ team: f.team, ids: [] }))}>
                      Clear the picked people
                    </button>
                  )}
                </div>
              </>
            )}
          </div>

          {hiddenPeople > 0 && (
            <span className={styles.filterNote}>
              {hiddenPeople} other{hiddenPeople === 1 ? '' : 's'} logged time this week
            </span>
          )}
        </div>
      )}

      {loading ? <div className={styles.loading}>Loading…</div> : listView ? (
        /* ── List view ── */
        <div className={styles.table}>
          <div className={styles.tableHeader}>
            <span>Date</span>
            {isAdmin && <span>Team Member</span>}
            <span>Job</span>
            <span>Description</span>
            <span style={{ textAlign: 'right' }}>Hours</span>
            <span />
          </div>
          {shownEntries.length === 0 ? <div className={styles.empty}>No entries this week.</div> : shownEntries.map(e => (
            <div key={e.id} className={styles.tableRow}>
              <div>{new Date(e.date).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' })}</div>
              {isAdmin && <div>{e.user_name}</div>}
              <div>{e.job_title ? <span className={styles.jobTag}>{formatJobNumber(e)}</span> : <span className={styles.muted}>General</span>}</div>
              <div className={styles.descCell}>{e.description || <span className={styles.muted}>—</span>}</div>
              <div style={{ textAlign: 'right', fontWeight: 600 }}>{parseFloat(e.hours).toFixed(2)}h</div>
              <div className={styles.actions}>
                <button className={styles.btnIcon} onClick={() => setModal({ entry: e })}>✏</button>
                {mayDelete(user) && <button className={styles.btnIcon} onClick={() => deleteEntry(e)}>🗑</button>}
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* ── Weekly grid view ── */
        <div className={styles.gridWrap} ref={gridWrapRef}>
          <table className={styles.weekGrid}>
            <thead>
              <tr>
                <th className={styles.staffCol}>Staff</th>
                {weekDates.map((d, i) => (
                  <th key={d} className={styles.dayCol}>
                    <div className={styles.dayName}>{DAYS[i]}</div>
                    <div className={styles.dayDate}>{new Date(d).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })}</div>
                  </th>
                ))}
                <th className={styles.totalCol}>Week Total</th>
                <th className={styles.totalCol}>Billable</th>
                <th className={styles.addCol} />
              </tr>
            </thead>
            <tbody>
              {staffList.map(u => {
                const weekTotal = weekTotalForUser(u.id);
                const billable = billableTotalForUser(u.id);
                const expanded = expandedUser === u.id;
                const mine = expanded ? entries.filter(e => e.user_id === u.id) : [];
                return (
                  // Their week opens directly under their own row, which is
                  // where someone looks for it. The panel inside is pinned to
                  // the scroll container, so it stays put when the grid is
                  // scrolled sideways.
                  <Fragment key={u.id}>
                  <tr className={`${styles.staffRow} ${expanded ? styles.staffRowOpen : ''}`}>
                      <td className={styles.staffCell} onClick={() => setExpandedUser(x => x === u.id ? null : u.id)} style={{ cursor: 'pointer' }}>
                        <span className={styles.expandChevron}>{expanded ? '▾' : '▸'}</span>
                        <div className={styles.avatar} style={{ background: avatarColour(u.id) }}>
                          {initials(u.name)}
                        </div>
                        <span className={styles.staffName}>{u.name}</span>
                        {weekDates.some(d => hasOverlap(entries.filter(e => e.user_id === u.id && e.date?.slice(0, 10) === d))) && (
                          <span className={styles.staffClashFlag} title="Overlapping entries this week — open the row to see them">⚠</span>
                        )}
                        {/* Hours the diary did not expect, still waiting on
                            the office. The same mark, because to whoever is
                            scanning the week it is the same job: open this
                            row, something needs settling. */}
                        {entries.some(e => e.user_id === u.id
                          && weekDates.includes(e.date?.slice(0, 10)) && needsApproval(e)) && (
                          <span className={styles.staffClashFlag}
                            title="Hours outside the diary this week, not approved yet — open the row to see them">⚠</span>
                        )}
                      </td>
                      {weekDates.map(d => {
                        const hrs = hoursForUserDay(u.id, d);
                        const dayEntries = entries.filter(e => e.user_id === u.id && e.date?.slice(0,10) === d);
                        // Flagged in the collapsed grid too, so a double-booked
                        // day can be spotted without opening every row.
                        const clash = hasOverlap(dayEntries) || dayEntries.some(needsApproval);
                        return (
                          <td key={d} className={[
                            styles.dayCell,
                            hrs > 0 ? styles.dayCellFilled : '',
                            clash ? styles.dayCellClash : '',
                          ].filter(Boolean).join(' ')}
                            onClick={() => hrs > 0 && setExpandedUser(x => x === u.id ? null : u.id)}
                            title={[
                              ...dayEntries.map(e => `${fmtHours(e.hours)}${e.job_id ? ` ${formatJobNumber(e)}` : ''}${e.description ? ` — ${e.description}` : ''}`),
                              hasOverlap(dayEntries) ? '⚠ Overlapping entries — open the row to see them' : '',
                              dayEntries.some(needsApproval)
                                ? '⚠ Hours outside the diary, waiting on the office — open the row to see them' : '',
                            ].filter(Boolean).join('\n')}>
                            {hrs > 0 ? fmtHours(hrs) : ''}
                            {clash && <span className={styles.dayCellClashMark}>⚠</span>}
                          </td>
                        );
                      })}
                      <td className={styles.weekTotalCell}>{weekTotal > 0 ? fmtHours(weekTotal) : <span className={styles.muted}>0:00</span>}</td>
                      <td className={styles.billableCell}>{billable > 0 ? fmtHours(billable) : <span className={styles.muted}>0:00</span>}</td>
                      <td className={styles.addBtnCell}>
                        <button className={styles.addRowBtn}
                          onClick={() => setModal({ prefillUser: u.id, prefillDate: weekFrom })}
                          title={`Log time for ${u.name}`}>+</button>
                      </td>
                  </tr>
                  {expanded && (
                    <tr className={styles.timelineRow}>
                      <td colSpan={11}>
                        <div className={styles.timelinePanelInline}
                          style={gridWidth ? { width: gridWidth } : undefined}>
                          <div className={styles.timelinePanelHead}>
                            <span className={styles.timelinePanelName}>{u.name}</span>
                            <span className={styles.timelinePanelWeek}>{weekLabel(weekFrom)}</span>
                            <button className={styles.timelinePanelClose}
                              onClick={() => setExpandedUser(null)} title="Close">✕</button>
                          </div>
                          {mine.length === 0 ? (
                            <div className={styles.empty}>No time logged this week.</div>
                          ) : (
                            <WeekTimeline
                              dates={weekDates}
                              dayLabels={DAYS}
                              entries={mine}
                              billingRates={billingRates}
                              onEntryClick={e => setModal({ entry: e })}
                              formatJob={e => (e.job_id ? formatJobNumber(e) : 'General')}
                            />
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
              {staffList.length === 0 && (
                <tr><td colSpan={11} className={styles.empty}>No team members found.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {modal && (
        <EntryModal
          entry={modal.entry}
          prefillUser={modal.prefillUser}
          prefillDate={modal.prefillDate}
          jobs={jobs}
          users={isAdmin ? users : [user]}
          billingRates={billingRates}
          currentUser={user}
          onSave={onSaved}
          onClose={() => setModal(null)}
        />
      )}
    </div>
  );
}
