import { useState, useEffect } from 'react';
import api from '../../lib/api';
import { formatJobNumber } from '../../lib/formatJobNumber';
import { htmlToText } from '../../lib/richText';
import { toLocalDateStr } from '../../lib/date';
import TeamMemberMultiSelect from '../../components/TeamMemberMultiSelect';
import styles from './Schedule.module.css';
import { overlayClose } from '../../lib/overlayClose';

// Build list of times 07:00–20:30 in 15-min steps
function buildTimeOptions() {
  const opts = [{ label: '— No time —', value: '' }];
  for (let h = 7; h <= 20; h++) {
    const maxMin = h === 20 ? 30 : 45;
    for (let m = 0; m <= maxMin; m += 15) {
      const hh = String(h).padStart(2, '0');
      const mm = String(m).padStart(2, '0');
      const value = `${hh}:${mm}`;
      const hour12 = h > 12 ? h - 12 : h === 0 ? 12 : h;
      const ampm = h >= 12 ? 'pm' : 'am';
      opts.push({ label: `${hour12}:${mm} ${ampm}`, value });
    }
  }
  return opts;
}
const TIME_OPTIONS = buildTimeOptions();
const LAST_TIME = TIME_OPTIONS[TIME_OPTIONS.length - 1].value;

// Appointments default to an hour and a half. Picking a start time that would
// run past the end of the list just pins the end to the last slot.
const DEFAULT_DURATION_MINS = 90;
function defaultEndTime(start) {
  if (!start) return '';
  const [h, m] = start.split(':').map(Number);
  const total = h * 60 + m + DEFAULT_DURATION_MINS;
  const end = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  return end > LAST_TIME ? LAST_TIME : end;
}

function TimeSelect({ value, onChange, label }) {
  return (
    <div className={styles.field}>
      <label>{label}</label>
      <select value={value} onChange={e => onChange(e.target.value)}>
        {TIME_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}

// Guess Sales vs Operations from the team member's role — always editable by the user
function guessApptType(role) {
  if (role === 'sales') return 'sales';
  if (role === 'operations' || role === 'field_tech' || role === 'subcontractor' || role === 'office') return 'operations';
  return '';
}

// Pass `existing` (an array of schedule rows sharing the same job/date/time/type —
// i.e. one logical appointment assigned to more than one person) to edit it instead
// of creating a new one. Only Admins get the multi-select checkbox list (isAdmin) —
// everyone else keeps the original single team-member dropdown.
//
// `copy` uses those same rows as a starting point but saves a new appointment,
// so a booking can be repeated for another team member or another day without
// re-entering the job, times and notes.
export default function AssignModal({
  date, jobId: initialJobId, userId: initialUserId, techMap = {}, techRoles = {},
  onClose, onAssigned, lockJob = false, lockedJobLabel = '', isAdmin = false,
  existing, copy = false,
}) {
  // Both modes read their opening values from `existing`; only editing writes
  // back to it.
  const source = existing?.length ? existing : null;
  const isEdit = !!source && !copy;
  const [jobs, setJobs] = useState([]);
  const [jobTechs, setJobTechs] = useState([]); // team members on the selected job
  // The roster this modal offers. Seeded from techMap when the caller has one
  // (the Schedule page), fetched otherwise (the job page opens this modal
  // without one) — so the list is never empty just because of who opened it.
  const [roster, setRoster] = useState(() =>
    Object.entries(techMap).map(([id, name]) => ({ id, name, role: techRoles[id] })));
  const [form, setForm] = useState({
    job_id: source ? source[0].job_id : (initialJobId || ''),
    user_ids: source ? source.map(e => e.user_id) : (initialUserId ? [initialUserId] : []),
    scheduled_date: source ? String(source[0].scheduled_date).slice(0, 10) : (date || toLocalDateStr()),
    start_time: source ? (source[0].start_time || '') : '',
    end_time: source ? (source[0].end_time || '') : '',
    appointment_type: source ? (source[0].appointment_type || '') : guessApptType(techRoles[initialUserId]),
    notes: source ? (source[0].notes || '') : '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // Once the user picks an end time themselves we stop re-deriving it, so
  // changing the start doesn't silently undo their choice. An appointment being
  // edited already has an end time they chose earlier.
  const [endTouched, setEndTouched] = useState(!!source && !!source[0].end_time);

  // A copy stays on the same job too — it is a repeat of that booking.
  const effectiveLockJob = lockJob || !!source;
  const effectiveLockedJobLabel = source
    ? `${formatJobNumber(source[0])}${source[0].customer_name ? ' — ' + source[0].customer_name : ''}`
    : lockedJobLabel;

  useEffect(() => {
    if (effectiveLockJob) return;
    api.get('/jobs', { params: { limit: 500 } }).then(r => {
      setJobs(r.data.jobs.filter(j => j.status !== 'complete' && j.status !== 'cancelled'));
    });
  }, [effectiveLockJob]);

  // Fetch the roster when the caller didn't hand one over. Keyed on the ids
  // rather than techMap itself: a caller that doesn't pass one gives a fresh
  // {} on every render, which would re-run this forever.
  const providedIds = Object.keys(techMap).join(',');
  useEffect(() => {
    if (providedIds) {
      setRoster(Object.entries(techMap).map(([id, name]) => ({ id, name, role: techRoles[id] })));
      return;
    }
    api.get('/users')
      // Someone who has left shouldn't be offered a booking.
      .then(r => setRoster(r.data.filter(u => u.is_active !== false)
        .map(u => ({ id: u.id, name: u.name, role: u.role }))))
      .catch(() => setRoster([]));
  }, [providedIds]);

  function set(k, v) { setForm(f => ({ ...f, [k]: v })); }
  function selectUser(id) {
    setForm(f => ({ ...f, user_ids: id ? [id] : [], appointment_type: guessApptType(techRoles[id]) }));
  }

  // When job changes, load its technicians. Keep the pre-selected team member
  // (e.g. from clicking a Day-view column) if they're assigned to the job.
  useEffect(() => {
    if (!form.job_id) { setJobTechs([]); return; }
    api.get(`/jobs/${form.job_id}`).then(r => {
      const techs = r.data.technicians || [];
      setJobTechs(techs);
      if (source) return; // keep the assignees we opened with, don't reset on load
      if (techs.length === 0) {
        if (!initialUserId) selectUser('');
      } else if (techs.some(t => t.id === initialUserId)) {
        selectUser(initialUserId);
      } else if (techs.length === 1) {
        selectUser(techs[0].id);
      } else {
        selectUser('');
      }
    }).catch(() => setJobTechs([]));
  }, [form.job_id]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!form.job_id || form.user_ids.length === 0 || !form.scheduled_date || !form.appointment_type) {
      setError('Please select a job, at least one team member, appointment type and date'); return;
    }
    setSaving(true); setError('');
    const shared = {
      job_id: form.job_id,
      scheduled_date: form.scheduled_date,
      start_time: form.start_time,
      end_time: form.end_time,
      appointment_type: form.appointment_type,
      notes: form.notes,
    };
    try {
      if (isEdit) {
        const originalByUser = new Map(source.map(e => [e.user_id, e]));
        const newUserIds = new Set(form.user_ids);
        const kept = source.filter(e => newUserIds.has(e.user_id));
        const added = form.user_ids.filter(id => !originalByUser.has(id));
        const removed = source.filter(e => !newUserIds.has(e.user_id));
        await Promise.all([
          ...kept.map(e => api.put(`/schedules/${e.id}`, shared)),
          ...added.map(user_id => api.post('/schedules', { ...shared, user_id })),
        ]);
        // Taken off last, once everybody staying is saved: the server lets an
        // admin who is not a super admin remove a person only while somebody
        // is still booked on the job that day.
        await Promise.all(removed.map(e => api.delete(`/schedules/${e.id}`, {
          params: { reassign: 1, date: form.scheduled_date },
        })));
      } else {
        await Promise.all(form.user_ids.map(user_id => api.post('/schedules', { ...shared, user_id })));
      }
      onAssigned();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to schedule');
    } finally {
      setSaving(false);
    }
  }

  // Everyone in the organisation, not just whoever is already on the job —
  // booking someone new is how they get added to it in the first place, so
  // limiting the list to existing members made that impossible.
  //
  // Subcontractors are left out: they're engaged per job rather than rostered,
  // so putting them on this list would be offering the wrong thing.
  const onJob = new Set(jobTechs.map(t => t.id));
  // Anyone already on the job is included even if the roster hasn't loaded, so
  // the list is never empty while the fetch is in flight.
  const byId = new Map([
    ...jobTechs.map(t => [t.id, { id: t.id, name: t.name, role: techRoles[t.id] }]),
    ...roster.map(u => [u.id, u]),
  ]);
  const techOptions = [...byId.values()]
    // Subcontractors are kept off the wider roster — they're engaged per job
    // rather than rostered — but one already on this job stays bookable, which
    // is what could be done before.
    .filter(u => u.role !== 'subcontractor' || onJob.has(u.id))
    .map(u => ({ id: u.id, name: u.name, onJob: onJob.has(u.id) }))
    // Already on the job first, since that's usually who is wanted.
    .sort((a, b) => (b.onJob - a.onJob) || a.name.localeCompare(b.name));

  const selectedJob = jobs.find(j => j.id === form.job_id);

  return (
    <div className={styles.modalOverlay} {...overlayClose(onClose)}>
      <div className={styles.eventModal} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h2>{isEdit ? 'Edit Appointment' : copy ? 'Copy Appointment' : 'Schedule Job'}</h2>
          <button className={styles.modalClose} onClick={onClose}>✕</button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className={styles.assignForm}>
            {error && <div className={styles.errorBanner}>{error}</div>}

            {/* Job selector */}
            <div className={styles.field}>
              <label>Job *</label>
              {effectiveLockJob ? (
                <input value={effectiveLockedJobLabel} disabled style={{ background: '#f8fafc', color: 'var(--color-text-muted)' }} />
              ) : (
                <select value={form.job_id} onChange={e => { set('job_id', e.target.value); selectUser(''); }}>
                  <option value="">Select a job…</option>
                  {jobs.map(j => (
                    <option key={j.id} value={j.id}>
                      {formatJobNumber(j)}{j.customer_name ? ` — ${j.customer_name}` : ''}{j.type ? ` (${j.type})` : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Show job description if available */}
            {!effectiveLockJob && selectedJob?.description && (
              <p className={styles.jobHint}>{htmlToText(selectedJob.description)}</p>
            )}

            {/* Team member(s) */}
            <div className={styles.field}>
              <label>Team Member{isAdmin ? '(s)' : ''} *</label>
              {isAdmin ? (
                <TeamMemberMultiSelect
                  options={techOptions.map(t => ({
                    ...t, hint: t.onJob ? '' : 'not on this job yet',
                  }))}
                  selected={form.user_ids}
                  onChange={ids => set('user_ids', ids)}
                  placeholder="Select team member(s)…"
                />
              ) : (
                <select value={form.user_ids[0] || ''} onChange={e => selectUser(e.target.value)}>
                  <option value="">Select team member…</option>
                  {techOptions.map(t => (
                    <option key={t.id} value={t.id}>
                      {t.name}{t.onJob ? '' : ' — not on this job yet'}
                    </option>
                  ))}
                </select>
              )}
              <span className={styles.fieldHint}>
                Anyone booked in is added to the job automatically.
              </span>
            </div>

            {/* Appointment type */}
            <div className={styles.field}>
              <label>Appointment Type *</label>
              <select value={form.appointment_type} onChange={e => set('appointment_type', e.target.value)}>
                <option value="">Select type…</option>
                <option value="sales">Sales</option>
                <option value="operations">Operations</option>
              </select>
            </div>

            {/* Date */}
            <div className={styles.field}>
              <label>Date *</label>
              <input type="date" value={form.scheduled_date} onChange={e => set('scheduled_date', e.target.value)} />
            </div>

            {/* Time pickers */}
            <div className={styles.timeRow}>
              <TimeSelect
                label="Start Time"
                value={form.start_time}
                onChange={v => setForm(f => ({
                  ...f,
                  start_time: v,
                  end_time: endTouched ? f.end_time : defaultEndTime(v),
                }))}
              />
              <TimeSelect
                label="End Time"
                value={form.end_time}
                onChange={v => { setEndTouched(true); set('end_time', v); }}
              />
            </div>

            {/* Appointment notes */}
            <div className={styles.field}>
              <label>Appointment Notes</label>
              <textarea rows={3} value={form.notes} onChange={e => set('notes', e.target.value)}
                placeholder="Notes specific to this appointment (separate from the job's own notes)…" />
            </div>
          </div>

          <div className={styles.modalFooter}>
            <button type="button" className={styles.btnSecondary} onClick={onClose}>Cancel</button>
            <button type="submit" className={styles.btnPrimary} disabled={saving}>
              {saving
                ? (isEdit ? 'Saving…' : 'Scheduling…')
                : (isEdit ? 'Save Changes' : copy ? 'Create Copy' : 'Add to Schedule')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
