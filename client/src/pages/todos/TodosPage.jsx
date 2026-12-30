import { useState, useEffect, useCallback } from 'react';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { mayDelete } from '../../lib/permissions';
import styles from './Todos.module.css';

// New to-dos default to the logged-in user — assigning to yourself is the
// common case, and at least one assignee is required either way.
const emptyForm = userId => ({
  description: '', notes: '', due_date: '', assignee_ids: userId ? [userId] : [],
});

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const fmtDate = d => new Date(d).toLocaleDateString('en-NZ', {
  day: 'numeric', month: 'short', year: 'numeric',
});

// Dated items are "due" the moment the date arrives; undated ones never are.
function dueState(todo) {
  if (!todo.due_date) return null;
  const due = todo.due_date.slice(0, 10);
  const today = todayStr();
  if (due < today) return 'overdue';
  if (due === today) return 'today';
  return 'upcoming';
}

const announceChange = () => window.dispatchEvent(new Event('todos-updated'));

// To-Do is what's on me. Assigned is what I've handed to other people and am
// waiting on: it is kept apart so it neither fills my own list nor keeps the
// badge in the menu lit while somebody else gets round to it.
const TABS = [
  { key: 'todo', label: 'To-Do', title: 'Tasks for you', empty: 'Nothing on the list' },
  { key: 'assigned', label: 'Assigned', title: 'Tasks you have given to other people, not yet done', empty: 'Nothing waiting on anyone else' },
  { key: 'done', label: 'Done', title: 'Finished tasks', empty: 'Nothing completed yet' },
];

export default function TodosPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState('todo');
  const [todos, setTodos] = useState([]);
  const [counts, setCounts] = useState({ todo: null, assigned: null, done: null });
  const [loading, setLoading] = useState(true);
  const [staff, setStaff] = useState([]);
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState(() => emptyForm(user?.id));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);

  const setField = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const toggleAssignee = id => setForm(f => ({
    ...f,
    assignee_ids: f.assignee_ids.includes(id)
      ? f.assignee_ids.filter(x => x !== id)
      : [...f.assignee_ids, id],
  }));

  const load = useCallback(() => {
    setLoading(true);
    api.get('/todos', { params: { view: tab } })
      .then(r => setTodos(r.data))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [tab]);

  useEffect(() => { load(); }, [load]);

  // Opening the list is what counts as having seen what's on it, so the green
  // "new" badge clears here. Runs once per visit, not per tab switch.
  useEffect(() => {
    api.post('/todos/mark-seen')
      .then(() => announceChange())
      .catch(() => {});
  }, []);

  // Counts for the tab headers — the inactive tabs' counts still have to be right
  const refreshCounts = useCallback(() => {
    ['todo', 'assigned', 'done'].forEach(view => {
      api.get('/todos', { params: { view } })
        .then(r => setCounts(c => ({ ...c, [view]: r.data.length })))
        .catch(() => {});
    });
  }, []);
  useEffect(() => { refreshCounts(); }, [refreshCounts, todos]);

  useEffect(() => {
    api.get('/users').then(r => setStaff(r.data.filter(u => u.is_active !== false))).catch(() => {});
  }, []);

  async function save(e) {
    e.preventDefault();
    if (!form.description.trim()) { setError('Description is required'); return; }
    if (form.assignee_ids.length === 0) { setError('Please choose at least one team member'); return; }
    setSaving(true); setError('');
    try {
      const payload = {
        description: form.description.trim(),
        notes: form.notes || null,
        due_date: form.due_date || null,
        assignee_ids: form.assignee_ids,
      };
      if (editing) await api.put(`/todos/${editing}`, payload);
      else await api.post('/todos', payload);
      setForm(emptyForm(user?.id)); setShowNew(false); setEditing(null);
      load(); announceChange();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save');
    } finally { setSaving(false); }
  }

  async function toggleDone(todo) {
    try {
      await api.patch(`/todos/${todo.id}/done`, { done: !todo.done });
      load(); announceChange();
    } catch { alert('Could not update'); }
  }

  async function remove(id) {
    if (!confirm('Delete this to-do?')) return;
    try { await api.delete(`/todos/${id}`); load(); announceChange(); }
    catch { alert('Delete failed'); }
  }

  function startEdit(todo) {
    setEditing(todo.id);
    setForm({
      description: todo.description,
      notes: todo.notes || '',
      due_date: todo.due_date ? todo.due_date.slice(0, 10) : '',
      assignee_ids: (todo.assignees || []).map(a => a.id),
    });
    setShowNew(true);
  }

  function cancelForm() {
    setShowNew(false); setEditing(null); setForm(emptyForm(user?.id)); setError('');
  }

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>To-Do List</h1>
        {!showNew && (
          <button className={styles.btnNew} onClick={() => setShowNew(true)}>+ New To-Do</button>
        )}
      </div>

      <div className={styles.tabs}>
        {TABS.map(t => (
          <button
            key={t.key}
            className={`${styles.tab} ${tab === t.key ? styles.tabActive : ''}`}
            onClick={() => setTab(t.key)}
            title={t.title}
          >
            {t.label} {counts[t.key] != null && <span className={styles.tabCount}>{counts[t.key]}</span>}
          </button>
        ))}
      </div>

      {showNew && (
        <form className={styles.form} onSubmit={save}>
          <div className={styles.formTitle}>{editing ? 'Edit To-Do' : 'New To-Do'}</div>

          <label className={styles.label}>Description</label>
          <input
            className={styles.input}
            value={form.description}
            onChange={e => setField('description', e.target.value)}
            placeholder="What needs doing?"
            autoFocus
          />

          <label className={styles.label}>Notes (optional)</label>
          <textarea
            className={styles.textarea}
            value={form.notes}
            onChange={e => setField('notes', e.target.value)}
            rows={2}
            placeholder="Any extra detail…"
          />

          <label className={styles.label}>Due date (optional)</label>
          <input
            type="date"
            className={`${styles.input} ${styles.dateInput}`}
            value={form.due_date}
            onChange={e => setField('due_date', e.target.value)}
          />
          <div className={styles.hint}>
            Leave blank to keep it as a reminder with no set date.
          </div>

          <label className={styles.label}>
            Assign to {form.assignee_ids.length > 1 && (
              <span className={styles.sharedTag}>Shared · {form.assignee_ids.length} people</span>
            )}
          </label>
          <div className={styles.assigneePicker}>
            {staff.map(u => (
              <label
                key={u.id}
                className={`${styles.assigneeOption} ${form.assignee_ids.includes(u.id) ? styles.assigneeOptionOn : ''}`}
              >
                <input
                  type="checkbox"
                  checked={form.assignee_ids.includes(u.id)}
                  onChange={() => toggleAssignee(u.id)}
                />
                {u.name}{u.id === user?.id ? ' (me)' : ''}
              </label>
            ))}
          </div>
          <div className={styles.hint}>
            Tick everyone who shares this task — they'll all see it on their list.
            Nobody else can.
          </div>

          {error && <div className={styles.error}>{error}</div>}

          <div className={styles.formButtons}>
            <button type="submit" className={styles.btnSave} disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Add To-Do'}
            </button>
            <button type="button" className={styles.btnCancel} onClick={cancelForm}>Cancel</button>
          </div>
        </form>
      )}

      {loading ? (
        <div className={styles.loading}>Loading…</div>
      ) : todos.length === 0 ? (
        <div className={styles.empty}>
          <div className={styles.emptyIcon}>{tab === 'done' ? '—' : '✓'}</div>
          <div>{TABS.find(t => t.key === tab).empty}</div>
        </div>
      ) : (
        <div className={styles.list}>
          {todos.map(todo => {
            const state = dueState(todo);
            return (
              <div key={todo.id} className={`${styles.row} ${todo.done ? styles.rowDone : ''}`}>
                <button
                  className={`${styles.check} ${todo.done ? styles.checkDone : ''}`}
                  onClick={() => toggleDone(todo)}
                  title={todo.done ? 'Mark as not done' : 'Mark as done'}
                >
                  {todo.done ? '✓' : ''}
                </button>

                <div className={styles.rowBody}>
                  <div className={styles.rowDesc}>{todo.description}</div>
                  {todo.notes && <div className={styles.rowNotes}>{todo.notes}</div>}
                  <div className={styles.rowMeta}>
                    {todo.due_date ? (
                      <span className={`${styles.due} ${styles[`due_${state}`]}`}>
                        {state === 'overdue' && 'Overdue · '}
                        {state === 'today' && 'Due today · '}
                        {fmtDate(todo.due_date)}
                      </span>
                    ) : (
                      <span className={styles.noDue}>Reminder — no date</span>
                    )}
                    {/* Who gave it (Kyle, 30/12/2026): a to-do from Claudia or
                        anybody else says so, so it's clear where it came from. */}
                    <span className={styles.assignedBy} data-testid="assigned-by">
                      {todo.created_by && todo.created_by === user?.id
                        ? 'Added by you'
                        : `Assigned by ${todo.created_by_name || 'the app'}`}
                    </span>
                    {(todo.assignees || []).length > 1 && (
                      <span className={styles.sharedBadge}>Shared</span>
                    )}
                    {(todo.assignees || []).map(a => (
                      <span
                        key={a.id}
                        className={`${styles.assignee} ${a.id === user?.id ? styles.assigneeMe : ''}`}
                      >
                        {a.name}
                      </span>
                    ))}
                    {todo.done && todo.done_at && (
                      <span className={styles.doneAt}>Done {fmtDate(todo.done_at)}</span>
                    )}
                  </div>
                </div>

                <div className={styles.rowActions}>
                  {!todo.done && (
                    <button className={styles.btnEdit} onClick={() => startEdit(todo)}>Edit</button>
                  )}
                  {mayDelete(user) && (
                    <button className={styles.btnDelete} onClick={() => remove(todo.id)}>Delete</button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
