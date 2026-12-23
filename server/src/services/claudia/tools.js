// What Claudia can do, as tools for Claude.
//
// Every tool goes through the app's own controllers, the same code the
// screens use, so the rules those apply (who sees whose diary, what is
// admin-only) apply here too. And every one runs as the person who asked,
// not as Claudia: asking her can never do more than the asker could do
// themselves. The only thing written under Claudia's own name is a note,
// because it is her saying it.
//
// Two sets. SIMPLE is what Haiku gets: look things up, add a note, start and
// stop the asker's own time. STANDARD (Sonnet) has the same tools today; the
// booking, quote and payroll tools that need an Approve / Discard step join it
// next, and only it.
const pool = require('../../db/pool');
const globalSearch = require('../globalSearch');
const jobs = require('../../controllers/jobController');
const schedules = require('../../controllers/scheduleController');
const timesheets = require('../../controllers/timesheetController');
const { htmlToText } = require('../../utils/sanitizeHtml');
const notes = require('./notes');

// Runs a controller as if a request had come in, and hands back what it
// would have sent. Route-level checks (requireRole and the like) are not
// in the controller, so each tool below does its own where the route has one.
function callController(fn, { user, params = {}, query = {}, body = {} }) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, data }); return this; },
      send(data) { resolve({ status: this.statusCode, data }); return this; },
      end() { resolve({ status: this.statusCode, data: null }); return this; },
      setHeader() {}, set() { return this; },
    };
    Promise.resolve(fn({ user, params, query, body, headers: {} }, res)).catch(reject);
  });
}

const jobLabel = j => j.external_ref
  || (j.job_number != null ? 'JB' + String(j.job_number).padStart(5, '0') : 'Job');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// "JB01646", "1646", "#1646", a Tradify-style reference, or the id itself.
async function findJob(ref) {
  const text = String(ref || '').trim();
  if (!text) return null;
  if (UUID.test(text)) {
    const { rows: [j] } = await pool.query('SELECT id, job_number, external_ref FROM jobs WHERE id = $1', [text]);
    return j || null;
  }
  const digits = /^(?:JB|#)?\s*0*(\d+)$/i.exec(text)?.[1];
  const { rows } = await pool.query(
    `SELECT id, job_number, external_ref FROM jobs
      WHERE ($1::int IS NOT NULL AND job_number = $1::int) OR LOWER(external_ref) = LOWER($2)
      ORDER BY created_at DESC LIMIT 2`,
    [digits ? Number(digits) : null, text]
  );
  return rows.length === 1 ? rows[0] : null;
}

async function findPerson(name) {
  const { rows } = await pool.query(
    `SELECT id, name FROM users WHERE is_active AND name ILIKE $1 ORDER BY name LIMIT 5`,
    [`%${String(name || '').trim()}%`]
  );
  return rows;
}

const plain = s => htmlToText(String(s ?? '')).trim();
const escapeHtml = s => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// A note is stored as rich text; plain paragraphs are all Claudia writes.
const toNoteHtml = text => String(text).trim().split(/\n{2,}/)
  .map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');

const NO_JOB = ref => `No single job matches "${ref}". Search for it with search_app first, then use its JB number.`;

// ── Definitions ──────────────────────────────────────────────────────────────

const strict = (name, description, properties = {}, required = Object.keys(properties)) => ({
  name, description,
  input_schema: { type: 'object', properties, required, additionalProperties: false },
  strict: true,
});

const DEFS = {
  search_app: strict('search_app',
    'Search the app for customers, jobs, quotes, invoices and appointments by a name, phone, ' +
    'address fragment or reference such as "JB01646" or "QT-0377". Up to six matches of each kind.',
    { query: { type: 'string', description: 'What to search for.' } }),

  get_job: strict('get_job',
    'Read one job: its status, type, description, customer and contact details, site, team, ' +
    'every booking on it, and its latest notes.',
    { job: { type: 'string', description: 'The job number, e.g. "JB01646" or "1646".' } }),

  list_bookings: strict('list_bookings',
    'List diary bookings between two dates, for one person or (if the asker can see the whole ' +
    'team diary) everyone.',
    {
      from: { type: 'string', description: 'YYYY-MM-DD, inclusive.' },
      to: { type: 'string', description: 'YYYY-MM-DD, inclusive.' },
      person: { type: ['string', 'null'], description: 'A team member\'s name, or null for everyone the asker can see.' },
    }),

  add_job_note: strict('add_job_note',
    'Add a note to a job, written as Claudia. Use it to record something on the job ' +
    '(the client called, materials arrived), not to reply to the asker: your final answer is ' +
    'posted on the job for you.',
    {
      job: { type: 'string', description: 'The job number, e.g. "JB01646".' },
      text: { type: 'string', description: 'The note, in plain text.' },
    }),

  start_my_timer: strict('start_my_timer',
    'Start the asker\'s own time on a job, as if they pressed Start on it. If they are already ' +
    'on the clock on another job, that one stops and this one starts.',
    { job: { type: 'string', description: 'The job number, e.g. "JB01646".' } }),

  stop_my_timer: strict('stop_my_timer',
    'Stop the asker\'s running timer. This only stops the clock: the hours themselves are ' +
    'entered on their timesheet by them, as usual.'),

  update_notes: strict('update_notes',
    'Rewrite your notes page: the short list of lasting rules and preferences the team has ' +
    'taught you, which you read on every request. Use it when someone tells you how they want ' +
    'something done from now on, or corrects you in a way that will come up again. Send the ' +
    `whole page, not just the new point: at most ${notes.LIMIT} characters, one short line per ` +
    'point, merging or dropping older points to stay inside it. Never record one-off details, ' +
    'anything about a single job, or customers\' personal details.',
    {
      notes: { type: 'string', description: 'The whole new notes page, in plain text.' },
      reason: { type: 'string', description: 'One line: what changed and why.' },
    }),

  hand_up: strict('hand_up',
    'Pass this request to a more capable colleague. Use it when the request needs anything ' +
    'your tools cannot do (booking, moving appointments, quotes, timesheets for payroll, ' +
    'several steps that depend on judgement), or when you are not confident. Do not attempt ' +
    'part of it first.',
    { reason: { type: 'string', description: 'One line: why.' } }),
};

const SIMPLE = ['search_app', 'get_job', 'list_bookings', 'add_job_note', 'start_my_timer', 'stop_my_timer', 'update_notes', 'hand_up'];
const STANDARD = ['search_app', 'get_job', 'list_bookings', 'add_job_note', 'start_my_timer', 'stop_my_timer', 'update_notes'];

const toolsFor = tier => (tier === 'simple' ? SIMPLE : STANDARD).map(n => DEFS[n]);

// Tools that change something, recorded on the request.
const WRITES = new Set(['add_job_note', 'start_my_timer', 'stop_my_timer', 'update_notes']);

// ── Running them ─────────────────────────────────────────────────────────────

// Returns { content, is_error?, summary? }. summary is set for writes that
// went through: what it did, in a line, for the record and the reply.
async function run(name, input, { asker, claudia, requestId }) {
  switch (name) {
    case 'search_app': {
      const result = await globalSearch.search(String(input.query || ''), asker);
      return { content: JSON.stringify(result) };
    }

    case 'get_job': {
      const job = await findJob(input.job);
      if (!job) return { content: NO_JOB(input.job), is_error: true };
      const { status, data } = await callController(jobs.get, { user: asker, params: { id: job.id } });
      if (status !== 200) return { content: data?.error || 'Could not read that job.', is_error: true };
      const bookings = await callController(schedules.list, { user: asker, query: { job: job.id } });
      return {
        content: JSON.stringify({
          job: jobLabel(data), status: data.status, type: data.type,
          description: plain(data.description),
          customer: {
            name: data.customer_name, contact: data.customer_contact_name,
            phone: data.customer_phone, mobile: data.customer_mobile, email: data.customer_email,
          },
          site: data.site_address || data.site_address_full || null,
          team: (data.technicians || []).map(t => t.name),
          bookings: (bookings.data || []).map(b => ({
            date: b.scheduled_date, start: b.start_time, end: b.end_time,
            who: b.tech_name, type: b.appointment_type, notes: b.notes,
          })),
          latest_notes: (data.notes || []).slice(0, 6).map(n => ({
            by: n.author_name, at: n.created_at, text: plain(n.content).slice(0, 800),
          })),
        }),
      };
    }

    case 'list_bookings': {
      const query = { from: input.from, to: input.to };
      if (input.person) {
        const people = await findPerson(input.person);
        if (people.length !== 1) {
          return {
            content: people.length
              ? `"${input.person}" could be ${people.map(p => p.name).join(', ')}. Which one?`
              : `Nobody on the team is called "${input.person}".`,
            is_error: true,
          };
        }
        query.tech = people[0].id;
      }
      const { status, data } = await callController(schedules.list, { user: asker, query });
      if (status !== 200) return { content: data?.error || 'Could not read the diary.', is_error: true };
      return {
        content: JSON.stringify(data.slice(0, 80).map(b => ({
          date: b.scheduled_date, start: b.start_time, end: b.end_time, who: b.tech_name,
          job: jobLabel(b), customer: b.customer_name, site: b.site_address,
          type: b.appointment_type, status: b.status,
        }))),
      };
    }

    case 'add_job_note': {
      const job = await findJob(input.job);
      if (!job) return { content: NO_JOB(input.job), is_error: true };
      const text = String(input.text || '').trim();
      if (!text) return { content: 'The note is empty.', is_error: true };
      const { status, data } = await callController(jobs.createNote, {
        user: claudia, params: { id: job.id }, body: { content: toNoteHtml(text) },
      });
      if (status !== 201) return { content: data?.error || 'Could not add the note.', is_error: true };
      return { content: 'Note added.', summary: `Added a note to ${jobLabel(job)}` };
    }

    case 'start_my_timer': {
      const job = await findJob(input.job);
      if (!job) return { content: NO_JOB(input.job), is_error: true };
      const { status, data } = await callController(timesheets.startTimer, {
        user: asker, body: { job_id: job.id },
      });
      if (status !== 201) return { content: data?.error || 'Could not start the timer.', is_error: true };
      return {
        content: `Timer running on ${jobLabel(job)} since ${new Date(data.started_at).toISOString()}.`,
        summary: `Started ${asker.name}'s time on ${jobLabel(job)}`,
      };
    }

    case 'stop_my_timer': {
      const { data } = await callController(timesheets.stopTimer, { user: asker });
      return data?.was_running
        ? { content: 'Timer stopped. Remind them to enter the hours on their timesheet.', summary: `Stopped ${asker.name}'s timer` }
        : { content: 'No timer was running for them.' };
    }

    case 'update_notes': {
      const reason = String(input.reason || '').trim();
      const saved = await notes.save(input.notes, { reason, requestId, askedBy: asker?.id });
      if (!saved.ok) return { content: saved.error, is_error: true };
      if (saved.unchanged) return { content: 'Your notes already say exactly that.' };
      return { content: 'Notes saved.', summary: `Updated her notes${reason ? `: ${reason}` : ''}` };
    }

    default:
      return { content: `Unknown tool: ${name}`, is_error: true };
  }
}

module.exports = { toolsFor, run, WRITES, findJob, jobLabel, toNoteHtml, callController };
