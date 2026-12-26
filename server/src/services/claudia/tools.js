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
// stop the asker's own time. STANDARD (Sonnet) also drafts quotes and
// invoices (Kyle, 23/12/2026): drafts only, every line off the Price List so
// its cost comes with it, and a person signs off before anything goes out.
const pool = require('../../db/pool');
const globalSearch = require('../globalSearch');
const jobs = require('../../controllers/jobController');
const schedules = require('../../controllers/scheduleController');
const timesheets = require('../../controllers/timesheetController');
const { htmlToText } = require('../../utils/sanitizeHtml');
const notes = require('./notes');
const quotes = require('../../controllers/quoteController');
const proposals = require('../../controllers/proposalController');
const billing = require('../../controllers/jobBillingController');
const { normaliseRole } = require('../../middleware/auth');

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

const money = cents => `$${(Number(cents || 0) / 100).toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const quoteLabel = q => (q.quote_number != null ? `QT-${String(q.quote_number).padStart(4, '0')}` : 'the quote');
const invoiceLabel = i => (i.invoice_number != null ? `INV-${String(i.invoice_number).padStart(4, '0')}` : 'the invoice');
const isAdmin = u => u?.role === 'admin';
const isOffice = u => isAdmin(u) || normaliseRole(u?.role) === 'office';

// Price List lines as asked for, or { error }. Only real, active products
// with a sell price: a line typed by hand has no cost behind it, so the
// margin on it would be a guess.
async function priceListLines(lines) {
  if (!Array.isArray(lines) || !lines.length) return { error: 'No lines given.' };
  if (lines.length > 60) return { error: 'At most 60 lines on one draft.' };
  const ids = lines.map(l => String(l?.product_id || ''));
  const bad = ids.find(id => !UUID.test(id));
  if (bad !== undefined) return { error: `"${bad}" is not a Price List product id. Find products with find_products and use their id.` };
  const { rows } = await pool.query(
    `SELECT id, name, description, quote_description, unit_price, unit, is_active FROM products WHERE id = ANY($1::uuid[])`, [ids]);
  const byId = new Map(rows.map(p => [p.id, p]));
  const out = [];
  for (const l of lines) {
    const p = byId.get(String(l.product_id));
    if (!p || !p.is_active) return { error: `Product ${l.product_id} is not on the Price List (or is archived). Find it with find_products.` };
    if (!(p.unit_price > 0)) return { error: `"${p.name}" has no sell price on the Price List, so it can't be quoted. Ask the office to price it first.` };
    const quantity = Number(l.quantity);
    if (!(Number.isFinite(quantity) && quantity > 0 && quantity <= 100000)) return { error: `The quantity for "${p.name}" must be more than 0.` };
    out.push({ product: p, quantity });
  }
  return { lines: out };
}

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

  find_products: strict('find_products',
    'Search the Price List for products and labour to quote or invoice, by name, code or category ' +
    '(e.g. "labour builder", "H4 post 100x100", "heat pump"). Returns each product\'s id, name, unit and ' +
    'sell price ex GST. Every line you put on a quote or invoice must be one of these.',
    { query: { type: 'string', description: 'What to look for.' } }),

  draft_quote: strict('draft_quote',
    'Draft a quote on a job, for the asker to check. It stays a draft: an admin approves it before it can ' +
    'be sent, and you never send it. Give either proposals or lines, not both. ' +
    'Fencing, decking and heat pump installs are priced with the app\'s calculators, which leave a ' +
    'proposal on the job (get_job lists them): quote those with proposals. If such a job has no proposal, ' +
    'don\'t price it from the Price List; say the calculator needs running on the job first. ' +
    'Anything else: lines from the Price List (find_products), never typed in.',
    {
      job: { type: 'string', description: 'The job number, e.g. "JB01646".' },
      proposals: {
        type: ['array', 'null'], items: { type: 'string' },
        description: 'Names of proposals on the job to quote, e.g. ["Proposal A"], or ["all"] for every one not yet on a quote. Null when giving lines.',
      },
      lines: {
        type: ['array', 'null'],
        items: {
          type: 'object', additionalProperties: false, required: ['product_id', 'quantity'],
          properties: {
            product_id: { type: 'string', description: 'The id find_products gave.' },
            quantity: { type: 'number', description: 'How many, in the product\'s unit (hours for labour).' },
          },
        },
        description: 'Price List lines. Null when quoting proposals.',
      },
      scope: { type: ['string', 'null'], description: 'One or two plain sentences on the work, for the quote\'s description, or null.' },
    }),

  draft_invoice: strict('draft_invoice',
    'Draft an invoice for a job, for an admin to check. It stays a draft in the app: an admin sends it and ' +
    'pushes it to Xero, never you. With lines null it bills the job\'s current line items (e.g. from an ' +
    'accepted quote); with lines, those Price List lines (find_products) are added to the job first and ' +
    'billed with the rest. Admins only.',
    {
      job: { type: 'string', description: 'The job number, e.g. "JB01646".' },
      lines: {
        type: ['array', 'null'],
        items: {
          type: 'object', additionalProperties: false, required: ['product_id', 'quantity'],
          properties: {
            product_id: { type: 'string', description: 'The id find_products gave.' },
            quantity: { type: 'number', description: 'How many, in the product\'s unit (hours for labour).' },
          },
        },
        description: 'Price List lines to add to the job before invoicing, or null to bill what is on it.',
      },
    }),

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

  // Supplier bills whose lines don't add up to the document (Kyle,
  // 26/12/2026): only these need a person, and only these does she look at.
  flagged_bills: strict('flagged_bills',
    'List scanned supplier bills flagged because their lines do not add up to the total printed on ' +
    'the PDF, with the suggested fix for each. Bills that add up go to Xero by themselves and are not ' +
    'listed. Read-only: suggest the fix to the person; never change a bill.',
    {}, []),

  // Sonnet's way up to Opus. Same name, so the loop treats it the same.
  hand_up_hard: strict('hand_up',
    'Pass this request to your most capable colleague. Only for genuinely hard requests: many steps ' +
    'that depend on each other, tricky judgement, or a price you can\'t work out with confidence. ' +
    'Do routine work yourself. Call it before changing anything, not halfway through.',
    { reason: { type: 'string', description: 'One line: why it is hard.' } }),
};

const SIMPLE = ['search_app', 'get_job', 'list_bookings', 'add_job_note', 'start_my_timer', 'stop_my_timer', 'update_notes', 'hand_up'];
const STANDARD = ['search_app', 'get_job', 'list_bookings', 'add_job_note', 'start_my_timer', 'stop_my_timer', 'update_notes',
  'find_products', 'draft_quote', 'draft_invoice', 'flagged_bills'];

// Haiku and Sonnet can each hand a request up one step; Opus, the last step,
// can't.
const toolsFor = tier => (tier === 'simple' ? SIMPLE : tier === 'standard' ? [...STANDARD, 'hand_up_hard'] : STANDARD).map(n => DEFS[n]);

// Tools that change something, recorded on the request.
const WRITES = new Set(['add_job_note', 'start_my_timer', 'stop_my_timer', 'update_notes', 'draft_quote', 'draft_invoice']);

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
      // What has been priced and billed, for quoting and invoicing. Proposals
      // carry costs, so only an admin sees them, as on the job page.
      const [{ rows: props }, { rows: qs }, { rows: invs }] = await Promise.all([
        isAdmin(asker)
          ? pool.query(`SELECT p.name, p.quote_wording IS NOT NULL AS from_calculator, q.quote_number
                          FROM job_proposals p LEFT JOIN quotes q ON q.id = p.quoted_on
                         WHERE p.job_id = $1 ORDER BY p.sort_order, p.created_at`, [job.id])
          : { rows: [] },
        isOffice(asker)
          ? pool.query(`SELECT quote_number, status, total FROM quotes WHERE job_id = $1 ORDER BY created_at`, [job.id])
          : { rows: [] },
        isAdmin(asker)
          ? pool.query(`SELECT invoice_number, status, total FROM invoices WHERE job_id = $1 ORDER BY created_at`, [job.id])
          : { rows: [] },
      ]);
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
          proposals: props.map(p => ({ name: p.name, from_calculator: p.from_calculator, quoted_on: p.quote_number != null ? quoteLabel(p) : null })),
          quotes: qs.map(q => ({ quote: quoteLabel(q), status: q.status, total_incl_gst: money(q.total) })),
          invoices: invs.map(i => ({ invoice: invoiceLabel(i), status: i.status, total_incl_gst: money(i.total) })),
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

    case 'find_products': {
      if (!isOffice(asker)) return { content: 'Only the office and admins can look up prices.', is_error: true };
      const words = String(input.query || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
      if (!words.length) return { content: 'Say what to look for.', is_error: true };
      const { rows } = await pool.query(
        `SELECT id, name, unit, unit_price, category, sku FROM products
          WHERE is_active AND ${words.map((_, i) => `LOWER(CONCAT_WS(' ', name, sku, category, subcategory_1, subcategory_2, description)) LIKE $${i + 1}`).join(' AND ')}
          ORDER BY name LIMIT 20`,
        words.map(w => `%${w.replace(/[%_\\]/g, m => '\\' + m)}%`));
      if (!rows.length) return { content: `Nothing on the Price List matches "${input.query}". Try fewer or different words.` };
      return {
        content: JSON.stringify(rows.map(p => ({
          id: p.id, name: p.name, unit: p.unit || 'each', sell_price_ex_gst: money(p.unit_price),
          category: p.category || null, code: p.sku || null,
        }))),
      };
    }

    case 'draft_quote': {
      if (!isOffice(asker)) return { content: 'Only the office and admins can quote.', is_error: true };
      const job = await findJob(input.job);
      if (!job) return { content: NO_JOB(input.job), is_error: true };
      const wantProposals = Array.isArray(input.proposals) && input.proposals.length;
      const wantLines = Array.isArray(input.lines) && input.lines.length;
      if (!!wantProposals === !!wantLines) return { content: 'Give either proposals or lines.', is_error: true };

      let quote;
      if (wantProposals) {
        if (!isAdmin(asker)) return { content: 'Only an admin can quote from proposals, as they carry costs.', is_error: true };
        const { rows: all } = await pool.query(
          `SELECT p.id, p.name, q.quote_number FROM job_proposals p LEFT JOIN quotes q ON q.id = p.quoted_on WHERE p.job_id = $1`, [job.id]);
        const asked = input.proposals.map(n => String(n).trim().toLowerCase());
        const chosen = asked.includes('all')
          ? all.filter(p => p.quote_number == null)
          : all.filter(p => asked.includes(String(p.name).trim().toLowerCase()));
        const missing = asked.filter(n => n !== 'all' && !all.some(p => String(p.name).trim().toLowerCase() === n));
        if (missing.length) return { content: `${jobLabel(job)} has no proposal called ${missing.map(m => `"${m}"`).join(', ')}. It has: ${all.map(p => p.name).join(', ') || 'none'}.`, is_error: true };
        if (!chosen.length) return { content: `Every proposal on ${jobLabel(job)} is already on a quote.`, is_error: true };
        const already = chosen.filter(p => p.quote_number != null);
        if (already.length) return { content: `${already.map(p => `"${p.name}" is already on ${quoteLabel(p)}`).join('; ')}. Check with the asker before quoting it again.`, is_error: true };
        const made = await callController(proposals.createQuote, { user: asker, params: { id: job.id }, body: { proposal_ids: chosen.map(p => p.id) } });
        if (made.status !== 201) return { content: made.data?.error || 'Could not draft the quote.', is_error: true };
        quote = made.data.quote;
      } else {
        const picked = await priceListLines(input.lines);
        if (picked.error) return { content: picked.error, is_error: true };
        // With the job's customer, as the job page sends it: a quote without
        // one has nobody to go to.
        const { rows: [{ customer_id: customerId } = {}] } = await pool.query('SELECT customer_id FROM jobs WHERE id = $1', [job.id]);
        const made = await callController(quotes.create, { user: asker, body: { job_id: job.id, customer_id: customerId || undefined } });
        if (made.status !== 201) return { content: made.data?.error || 'Could not draft the quote.', is_error: true };
        quote = made.data;
        // Only the lines asked for: the job's own lines are copied onto a new
        // quote, and this one is exactly what Claudia was asked to price.
        const saved = await callController(quotes.updateLineItems, {
          user: asker, params: { id: quote.id },
          body: { items: picked.lines.map(l => ({
            description: l.product.description || l.product.name, quantity: l.quantity,
            unit_price: l.product.unit_price / 100, product_id: l.product.id, product_name: l.product.name,
          })) },
        });
        if (saved.status !== 200) return { content: saved.data?.error || 'Could not price the quote.', is_error: true };
        quote = { ...quote, ...saved.data };
        // Each product's quote wording under the standard wording, as adding
        // a product on the quote page does.
        const bullets = [...new Set(picked.lines.map(l => String(l.product.quote_description || '').trim()).filter(Boolean))];
        if (bullets.length) {
          await pool.query(`UPDATE quotes SET notes = CONCAT_WS('<div><br></div>', NULLIF(notes, ''), $1::text) WHERE id = $2`,
            [`<ul>${bullets.map(b => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`, quote.id]);
        }
      }
      const scope = String(input.scope || '').trim();
      if (scope) {
        await pool.query(`UPDATE quotes SET notes = CONCAT_WS('<div><br></div>', NULLIF(notes, ''), $1::text) WHERE id = $2`,
          [toNoteHtml(scope.slice(0, 1500)), quote.id]);
      }
      const { rows: [q] } = await pool.query(
        `UPDATE quotes SET claudia_request_id = $1 WHERE id = $2 RETURNING quote_number, subtotal, total`, [requestId || null, quote.id]);
      const { rows: lines } = await pool.query(
        `SELECT description, quantity, unit_price FROM line_items WHERE quote_id = $1 ORDER BY created_at`, [quote.id]);
      return {
        content: JSON.stringify({
          drafted: quoteLabel(q), job: jobLabel(job), subtotal_ex_gst: money(q.subtotal), total_incl_gst: money(q.total),
          lines: lines.map(l => ({ description: plain(l.description).slice(0, 120), quantity: Number(l.quantity), each_ex_gst: money(l.unit_price) })),
          next: 'It is a draft. Tell the asker to check it; an admin approves it before it can be sent.',
        }),
        summary: `Drafted ${quoteLabel(q)} on ${jobLabel(job)}, ${money(q.subtotal)} + GST, for an admin to approve`,
      };
    }

    case 'draft_invoice': {
      if (!isAdmin(asker)) return { content: 'Only an admin can raise invoices.', is_error: true };
      const job = await findJob(input.job);
      if (!job) return { content: NO_JOB(input.job), is_error: true };
      const { rows: [open] } = await pool.query(
        `SELECT invoice_number FROM invoices WHERE job_id = $1 AND status = 'draft' ORDER BY created_at DESC LIMIT 1`, [job.id]);
      if (open) return { content: `${invoiceLabel(open)} is already a draft invoice on ${jobLabel(job)}. Check with the asker rather than raising a second.`, is_error: true };
      let picked = null;
      if (Array.isArray(input.lines) && input.lines.length) {
        picked = await priceListLines(input.lines);
        if (picked.error) return { content: picked.error, is_error: true };
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const l of picked?.lines || []) {
          await client.query(
            `INSERT INTO line_items (job_id, description, quantity, unit_price, product_id, product_name) VALUES ($1,$2,$3,$4,$5,$6)`,
            [job.id, l.product.description || l.product.name, l.quantity, l.product.unit_price, l.product.id, l.product.name]);
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally { client.release(); }
      const made = await callController(billing.createInvoiceFromLineItems, { user: asker, params: { id: job.id }, body: {} });
      if (made.status !== 201) return { content: made.data?.error || 'Could not draft the invoice.', is_error: true };
      const { rows: [inv] } = await pool.query(
        `UPDATE invoices SET claudia_request_id = $1 WHERE id = $2 RETURNING invoice_number, subtotal, total`, [requestId || null, made.data.id]);
      const { rows: lines } = await pool.query(
        `SELECT description, quantity, unit_price FROM line_items WHERE job_id = $1 AND quote_id IS NULL ORDER BY created_at`, [job.id]);
      return {
        content: JSON.stringify({
          drafted: invoiceLabel(inv), job: jobLabel(job), subtotal_ex_gst: money(inv.subtotal), total_incl_gst: money(inv.total),
          lines: lines.map(l => ({ description: plain(l.description).slice(0, 120), quantity: Number(l.quantity), each_ex_gst: money(l.unit_price) })),
          next: 'It is a draft in the app. An admin checks it, sends it and pushes it to Xero.',
        }),
        summary: `Drafted ${invoiceLabel(inv)} for ${jobLabel(job)}, ${money(inv.subtotal)} + GST, for an admin to check and send`,
      };
    }

    case 'flagged_bills': {
      const { rows } = await pool.query(
        `SELECT s.supplier, s.invoice_number, s.total_check_note, s.created_at, j.job_number
           FROM job_cost_scans s LEFT JOIN jobs j ON j.id = s.job_id
          WHERE s.total_check = 'mismatch' AND s.xero_bill_id IS NULL
          ORDER BY s.created_at DESC LIMIT 20`);
      return {
        content: JSON.stringify(rows.map(r => ({
          supplier: r.supplier, invoice: r.invoice_number,
          job: r.job_number != null ? `JB${String(r.job_number).padStart(5, '0')}` : null,
          scanned: r.created_at, problem_and_suggested_fix: r.total_check_note,
        }))),
      };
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
