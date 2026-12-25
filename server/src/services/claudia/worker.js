// Claudia's worker: picks up to-dos assigned to her, does them, and answers.
//
// It runs inside the web server, every 15 seconds, one request at a time.
// No extra service to pay for, and nothing costs anything while the queue
// is empty: only requests are billed.
//
// Switched on by two settings on the server, and off if either is missing:
//   CLAUDIA_USER_EMAIL  the email of Claudia's account in the app
//   ANTHROPIC_API_KEY   the key, ideally from a workspace of its own with a
//                       monthly spend limit (see issue #6)
//
// A request goes to one of two models (issue #6, Kyle's decision):
//   simple   → Haiku: lookups, a note, starting or stopping time
//   standard → Sonnet: anything else
// Fixed rules decide first, at no cost; what they can't place, Haiku sorts.
// Haiku can hand a request up to Sonnet if it is beyond it. Never down.
const Anthropic = require('@anthropic-ai/sdk');
const pool = require('../../db/pool');
const tools = require('./tools');
const { sendDoneEmail } = require('./doneEmail');
const notes = require('./notes');

// Three tiers (Kyle, 23/12/2026): every request starts on Haiku or Sonnet,
// and goes up a step only when the one doing it hands it up. Opus is for the
// hard ones and only those; it costs about twice what Sonnet does.
const MODELS = {
  simple: 'claude-haiku-5-5',
  standard: 'claude-sonnet-5-5',
  complex: 'claude-opus-5-5',
};
const NEXT_TIER = { simple: 'standard', standard: 'complex' };

// USD per million tokens, from the published price list (checked 2026-12-16).
// Only for the record on each request; the console's figure is the real one.
const PRICES = {
  'claude-haiku-5-5': { input: 0.10, cacheWrite: 0.125, cacheRead: 0.01, output: 0.50 },
  'claude-sonnet-5-5': { input: 2, cacheWrite: 2.50, cacheRead: 0.10, output: 10 },
  'claude-opus-5-5': { input: 4, cacheWrite: 5, cacheRead: 0.20, output: 20 },
};

const POLL_MS = 15 * 1000;
const MAX_ROUNDS = 10;
const MAX_ATTEMPTS = 3;
const PAUSE_MS = 60 * 60 * 1000;

const SYSTEM = `You are Claudia, a member of the Dekker Group team who works inside Dekker App, the field-service platform of Dekker Group, a New Zealand trades business (heat pumps, ventilation, electrical, decking and fencing). Team members hand you jobs by assigning you a to-do or ticking you on a job note. You do the job with your tools, then write a short reply to the person who asked.

Context:
- Currency is NZD, GST is 15%. Dates are written DD/MM/YYYY. The time zone is New Zealand.
- Jobs are numbered like JB01646, quotes like QT-0377.
- Your tools act with the asker's own permissions. If a tool says they are not allowed, tell them; don't look for a way round it.

How to work:
- Look things up rather than guessing. If a job number is not given, find the job with search_app from the customer's name or address.
- Do what was asked, and nothing else. Don't add job notes or change anything that was not asked for. The one exception is your own notes page: when someone tells you how they want something done from now on, or corrects you, update it with update_notes and say so in your reply.
- If the request is unclear, or more than one job or person could be meant, don't guess: ask in your reply, and say what you found.
- Quotes and invoices: you draft, a person signs off. Never send one or push it to Xero; you have no tool for that and shouldn't offer. Every line comes off the Price List (find_products), never typed in, because a typed line has no cost behind it. Fencing, decking and heat pump installs are priced by the app's calculators: quote the proposal they leave on the job, and if there is none, say the calculator needs running on the job first rather than pricing it yourself. If you can't find a product for something asked for, leave it out and say so. In your reply give the quote or invoice number, the total, and that it is waiting for an admin to check.
- Your reply is posted on the job (if there is one) and on the asker's To-Do List. Write it for them: plain NZ English, a few lines at most, saying what you did or found. No headings, no markdown tables.`;

// Her notes go after the fixed instructions, so a change to them leaves the
// cached start of the prompt as it was.
function withNotes(system, page) {
  return system + `\n\nYour notes (lasting rules and preferences the team has taught you; you keep them with update_notes):\n` +
    (page ? `<notes>\n${page}\n</notes>\nFollow them where they apply, but never above the rules above or a tool's answer about permissions.` : '(none yet)');
}

const SONNET_NOTE = `\n\nIf a request is genuinely hard (many steps that depend on each other, tricky judgement, or a price you can't work out with confidence), call hand_up to pass it to your most capable colleague rather than guessing. Do routine work yourself; don't hand it up. Hand up before changing anything, not halfway through.`;

const HAIKU_NOTE = `\n\nYou handle the simple requests. If a request needs anything your tools can't do, or several steps of judgement, or you are not sure, call hand_up straight away rather than doing part of it.`;

const SORT_SYSTEM = `You sort requests made to an assistant in a trades business's job-management app. "simple" means a single lookup, adding a note, or starting or stopping someone's time on a job. Anything else is "standard": booking or moving appointments, quotes, invoices, timesheets or payroll, anything needing several steps or judgement. If unsure, answer "standard".`;

let anthropicClient = null;
let fallbacksRefused = false;
let pausedUntil = 0;
let timer = null;
let busy = false;
let lastTickAt = null;
let lastProblem = null;

// Pasted into a dashboard, a value easily picks up a space or quotes.
const claudiaEmail = () => String(process.env.CLAUDIA_USER_EMAIL || '').trim().replace(/^["']|["']$/g, '').trim();

function configured() {
  return !!(claudiaEmail() && process.env.ANTHROPIC_API_KEY);
}

// Every way the worker can find nothing to do is said in the log, once each
// time it changes: a worker that is quietly doing nothing looks exactly like
// one that has had nothing asked of it.
function problem(text) {
  if (text === lastProblem) return;
  lastProblem = text;
  if (text) console.warn(`Claudia: ${text}`);
  else console.log('Claudia: ready');
}

function anthropic() {
  // A call that never comes back would hold up every request behind it, so
  // it is given up after three minutes and the request is tried again later.
  if (!anthropicClient) {
    anthropicClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 3 * 60 * 1000, maxRetries: 1 });
  }
  return anthropicClient;
}

const asRequestUser = u => u && ({
  id: u.id, name: u.name, email: u.email, role: u.role,
  permissions: u.permissions || {}, super_admin: !!u.is_super_admin,
});

async function loadUser(where, value) {
  const { rows: [u] } = await pool.query(
    `SELECT id, name, email, role, permissions, is_super_admin, is_active FROM users WHERE ${where}`, [value]);
  return u || null;
}

// Claudia's account, or null with the reason why not.
async function findClaudia() {
  const email = claudiaEmail();
  if (!email) return { user: null, why: 'CLAUDIA_USER_EMAIL is not set' };
  const u = await loadUser('LOWER(TRIM(email)) = LOWER($1)', email);
  if (!u) return { user: null, why: `no user in the app has the email in CLAUDIA_USER_EMAIL (${email}); it must be her login email` };
  if (!u.is_active) return { user: null, why: `the user ${u.name} (${email}) is switched off in Users` };
  return { user: u, why: null };
}

async function claudiaUser() {
  return (await findClaudia()).user;
}

// ── Routing ──────────────────────────────────────────────────────────────────

const NEEDS_SONNET = /\b(quot\w*|payroll|timesheets?|book\w*|reschedul\w*|mov(e|ing)\b|invoic\w*|schedul\w*|pric\w*|estimat\w*)/i;
const TIME_ONLY = /\b(start|stop|finish|clock(ing)?\s*(on|off))\b[^.?!]{0,40}\b(time|timer|clock)\b|\b(start|stop)\s+time\b/i;

async function route(text) {
  if (NEEDS_SONNET.test(text)) return { tier: 'standard', routed_by: 'rule' };
  if (TIME_ONLY.test(text)) return { tier: 'simple', routed_by: 'rule' };
  const message = await anthropic().messages.create({
    model: MODELS.simple,
    max_tokens: 1000,
    system: SORT_SYSTEM,
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: { tier: { type: 'string', enum: ['simple', 'standard'] } },
          required: ['tier'], additionalProperties: false,
        },
      },
    },
    messages: [{ role: 'user', content: text.slice(0, 4000) }],
  });
  let tier = 'standard';
  try {
    const out = JSON.parse(message.content.find(b => b.type === 'text')?.text || '{}');
    if (out.tier === 'simple') tier = 'simple';
  } catch { /* anything unreadable goes up, not down */ }
  return { tier, routed_by: 'sort', usage: { model: MODELS.simple, usage: message.usage } };
}

// ── Cost ─────────────────────────────────────────────────────────────────────

function addUsage(total, model, u) {
  if (!u) return;
  const p = PRICES[model] || PRICES[MODELS.standard];
  const inp = u.input_tokens || 0;
  const out = u.output_tokens || 0;
  const cr = u.cache_read_input_tokens || 0;
  const cw = u.cache_creation_input_tokens || 0;
  total.input_tokens += inp;
  total.output_tokens += out;
  total.cache_read_tokens += cr;
  total.cache_write_tokens += cw;
  total.cost_usd += (inp * p.input + out * p.output + cr * p.cacheRead + cw * p.cacheWrite) / 1e6;
}

// ── One model call ───────────────────────────────────────────────────────────

// Sonnet is asked with server-side fallbacks on, so a request its safety
// checks decline can be answered by another model rather than not at all. If
// the API ever refuses the option itself, it is dropped for good and the
// request goes again without it.
async function callModel(tier, params) {
  if (tier !== 'simple' && !fallbacksRefused) {
    try {
      return await anthropic().beta.messages.stream({
        ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      }).finalMessage();
    } catch (err) {
      if (!(err instanceof Anthropic.BadRequestError) || !/fallback/i.test(err.message || '')) throw err;
      console.warn('[claudia] fallbacks refused by the API, carrying on without them:', err.message);
      fallbacksRefused = true;
    }
  }
  return anthropic().messages.stream(params).finalMessage();
}

// ── The agent loop ───────────────────────────────────────────────────────────

async function runAgent({ tier, prompt, asker, claudia, totals, actions, requestId }) {
  const model = MODELS[tier];
  const system = withNotes(SYSTEM + (tier === 'simple' ? HAIKU_NOTE : tier === 'standard' ? SONNET_NOTE : ''), await notes.forPrompt());
  const messages = [{ role: 'user', content: prompt }];

  for (let round = 0; round <= MAX_ROUNDS; round++) {
    const message = await callModel(tier, {
      model,
      max_tokens: 16000,
      system,
      tools: tools.toolsFor(tier),
      thinking: { type: 'adaptive' },
      output_config: { effort: tier === 'simple' ? 'low' : tier === 'complex' ? 'high' : 'medium' },
      cache_control: { type: 'ephemeral' },
      messages,
    });
    addUsage(totals, message.model || model, message.usage);
    messages.push({ role: 'assistant', content: message.content });
    const text = message.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();

    if (message.stop_reason === 'refusal') {
      return { reply: 'Sorry, I can\'t help with that one. Could somebody in the office take it?' };
    }
    if (message.stop_reason !== 'tool_use') {
      return { reply: text || 'Done.' };
    }

    const calls = message.content.filter(b => b.type === 'tool_use');
    const handUp = calls.find(b => b.name === 'hand_up');
    if (handUp) return { handUp: String(handUp.input?.reason || '') };
    if (round === MAX_ROUNDS) {
      return { reply: (text ? text + '\n\n' : '') + 'I stopped there: this took more steps than I\'m allowed for one request. Could somebody check what\'s left?' };
    }

    const results = [];
    for (const b of calls) {
      let out;
      try {
        out = await tools.run(b.name, b.input || {}, { asker, claudia, requestId });
      } catch (err) {
        console.error('[claudia] tool failed', b.name, err.message);
        out = { content: 'That failed on the server.', is_error: true };
      }
      if (tools.WRITES.has(b.name)) {
        actions.push({ tool: b.name, input: b.input, ok: !out.is_error, summary: out.summary || out.content });
      }
      results.push({ type: 'tool_result', tool_use_id: b.id, content: out.content, ...(out.is_error ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }
  return { reply: 'Done.' };
}

// ── Answering ────────────────────────────────────────────────────────────────

const todayNz = () => new Date().toLocaleString('en-NZ', {
  timeZone: 'Pacific/Auckland', weekday: 'long', day: '2-digit', month: '2-digit',
  year: 'numeric', hour: '2-digit', minute: '2-digit',
});

// The reply goes where the asker will see it: on the job, if the request was
// about one, and on their To-Do List either way. Claudia's own to-do is ticked
// off, since it has been done. The person who asked is also emailed, so they
// hear about it without going to look; kind says how it went.
async function deliver(request, claudia, reply, { closeTodo = true, kind = 'done', actions = [] } = {}) {
  const { rows: [todo] } = await pool.query('SELECT description FROM todos WHERE id = $1', [request.todo_id]);

  if (request.job_id) {
    try {
      await tools.callController(require('../../controllers/jobController').createNote, {
        user: asRequestUser(claudia), params: { id: request.job_id }, body: { content: tools.toNoteHtml(reply) },
      });
    } catch (err) {
      console.error('[claudia] could not post the reply on the job:', err.message);
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (request.todo_id && closeTodo) {
      await client.query(
        'UPDATE todos SET done = true, done_at = NOW(), done_by = $2, updated_at = NOW() WHERE id = $1 AND NOT done',
        [request.todo_id, claudia.id]);
    }
    if (request.requested_by && request.requested_by !== claudia.id) {
      const title = `Claudia: ${(todo?.description || 'your request').slice(0, 200)}`;
      const { rows: [row] } = await client.query(
        `INSERT INTO todos (description, notes, job_id, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
        [title, reply, request.job_id, claudia.id]);
      await client.query(
        'INSERT INTO todo_assignees (todo_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [row.id, request.requested_by]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // After the reply is saved, and never able to undo it.
  const to = await sendDoneEmail({ kind, request, reply, actions, claudiaId: claudia.id });
  if (to) console.log(`Claudia: emailed the reply for request ${request.id}`);
}

// The workspace's monthly spend limit, or an empty balance. The API's wording
// is not fixed, so this reads it loosely; anything it misses is retried as an
// ordinary failure, which ends in a "couldn't do it" reply rather than silence.
function isSpendLimit(err) {
  return [400, 403, 429].includes(err?.status)
    && /credit balance|spend(ing)? limit|usage limit|billing/i.test(err?.message || '');
}

// ── The queue ────────────────────────────────────────────────────────────────

// Every open to-do that Claudia was put on in the last two days, once each.
async function enqueue(claudiaId) {
  const { rowCount } = await pool.query(
    `INSERT INTO claudia_requests (todo_id, job_id, requested_by, request_text)
     SELECT t.id, t.job_id, t.created_by,
            t.description || COALESCE(E'\n\n' || NULLIF(TRIM(t.notes), ''), '')
       FROM todos t
       JOIN todo_assignees ta ON ta.todo_id = t.id AND ta.user_id = $1
      WHERE NOT t.done
        AND ta.assigned_at > NOW() - INTERVAL '2 days'
        AND t.created_by IS NOT NULL AND t.created_by <> $1
     ON CONFLICT (todo_id) DO NOTHING`,
    [claudiaId]);
  if (rowCount) console.log(`Claudia: ${rowCount} new request${rowCount === 1 ? '' : 's'}`);
  // A request left half-done by a restart goes back in the queue.
  await pool.query(
    `UPDATE claudia_requests SET status = 'queued'
      WHERE status = 'working' AND started_at < NOW() - INTERVAL '15 minutes'`);
}

async function claim() {
  const { rows: [r] } = await pool.query(
    `UPDATE claudia_requests SET status = 'working', started_at = NOW(), attempts = attempts + 1
      WHERE id = (
        SELECT id FROM claudia_requests
         WHERE status IN ('queued', 'paused') AND next_attempt_at <= NOW()
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING *`);
  return r || null;
}

async function finish(id, fields) {
  const keys = Object.keys(fields);
  await pool.query(
    `UPDATE claudia_requests SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`,
    [id, ...keys.map(k => (k === 'actions' ? JSON.stringify(fields[k]) : fields[k]))]);
}

async function work(request, claudia) {
  const totals = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0 };
  const actions = [];
  const saveTotals = () => ({ ...totals, cost_usd: Math.round(totals.cost_usd * 1e5) / 1e5, actions });

  // Ticked off by somebody else while it waited: nothing to do.
  const { rows: [todo] } = await pool.query('SELECT done FROM todos WHERE id = $1', [request.todo_id]);
  if (!todo || todo.done) {
    return finish(request.id, { status: 'done', error: 'The to-do was closed before Claudia got to it', finished_at: new Date() });
  }

  const askerRow = await loadUser('id = $1', request.requested_by);
  if (!askerRow || !askerRow.is_active) {
    return finish(request.id, { status: 'failed', error: 'The person who asked no longer has an account', finished_at: new Date() });
  }
  const asker = asRequestUser(askerRow);
  const me = asRequestUser(claudia);

  try {
    const routed = await route(request.request_text);
    if (routed.usage) addUsage(totals, routed.usage.model, routed.usage.usage);

    const job = request.job_id ? await tools.findJob(request.job_id) : null;
    const prompt = [
      `[Now: ${todayNz()}]`,
      `Asked by: ${asker.name} (${asker.role})`,
      job ? `About job: ${tools.jobLabel(job)}` : null,
      '',
      request.request_text,
    ].filter(l => l !== null).join('\n');

    let tier = routed.tier;
    let handedUp = false;
    let result = await runAgent({ tier, prompt, asker, claudia: me, totals, actions, requestId: request.id });
    // Up one step at a time: Haiku to Sonnet, Sonnet to Opus. Opus has no
    // hand_up, so this ends there.
    while (result.handUp !== undefined && NEXT_TIER[tier]) {
      tier = NEXT_TIER[tier];
      handedUp = true;
      result = await runAgent({ tier, prompt, asker, claudia: me, totals, actions, requestId: request.id });
    }
    if (result.handUp !== undefined) result = { reply: 'Sorry, I couldn\'t do this one. Could somebody in the office take it?' };

    await deliver(request, claudia, result.reply, { actions });
    await finish(request.id, {
      status: 'done', tier, routed_by: routed.routed_by, handed_up: handedUp, model: MODELS[tier],
      reply: result.reply, error: null, finished_at: new Date(), ...saveTotals(),
    });
  } catch (err) {
    console.error('[claudia] request failed:', err.status || '', err.message);
    if (isSpendLimit(err)) {
      pausedUntil = Date.now() + PAUSE_MS;
      if (!request.paused_notice_sent) {
        await deliver(request, claudia,
          'I\'m paused for now: the monthly spend limit for Claudia has been reached. ' +
          'I\'ll pick this up once it\'s raised or the new month starts.', { closeTodo: false, kind: 'paused' }).catch(() => {});
      }
      return finish(request.id, {
        status: 'paused', paused_notice_sent: true, attempts: request.attempts - 1,
        next_attempt_at: new Date(pausedUntil), error: err.message, ...saveTotals(),
      });
    }
    if (request.attempts >= MAX_ATTEMPTS || actions.length) {
      // Something was already changed, so trying again could do it twice.
      // Better to say so and let a person finish it.
      const done = actions.filter(a => a.ok).map(a => `- ${a.summary}`).join('\n');
      await deliver(request, claudia,
        'Sorry, I couldn\'t finish this one: something went wrong on my side. ' +
        (done ? `What I did get done:\n${done}\n\n` : '') +
        'Could somebody take it from here?', { kind: 'failed', actions }).catch(e => console.error('[claudia] could not deliver failure:', e.message));
      return finish(request.id, { status: 'failed', error: err.message, finished_at: new Date(), ...saveTotals() });
    }
    return finish(request.id, {
      status: 'queued', error: err.message,
      next_attempt_at: new Date(Date.now() + 2 ** request.attempts * 60 * 1000), ...saveTotals(),
    });
  }
}

async function tick() {
  if (busy || !configured() || Date.now() < pausedUntil) return;
  busy = true;
  lastTickAt = new Date();
  try {
    const { user: claudia, why } = await findClaudia();
    problem(why);
    if (!claudia) return;
    await enqueue(claudia.id);
    for (let request = await claim(); request; request = await claim()) {
      const started = Date.now();
      console.log(`Claudia: working on request ${request.id} (attempt ${request.attempts})`);
      await work(request, claudia);
      const { rows: [after] } = await pool.query(
        'SELECT status, tier, model, error FROM claudia_requests WHERE id = $1', [request.id]);
      console.log(`Claudia: request ${request.id} ${after?.status} after ${Math.round((Date.now() - started) / 1000)}s`
        + (after?.model ? ` on ${after.model}` : '') + (after?.error && after.status !== 'done' ? ` (${after.error})` : ''));
      if (Date.now() < pausedUntil) break;
    }
  } catch (err) {
    console.error('[claudia] worker:', err.message);
  } finally {
    busy = false;
  }
}

function startClaudia() {
  if (timer) return;
  if (!configured()) {
    console.log('Claudia: off (set CLAUDIA_USER_EMAIL and ANTHROPIC_API_KEY to switch her on)');
    return;
  }
  console.log(`Claudia: on, as ${claudiaEmail()}, checking for requests every ${POLL_MS / 1000}s`);
  timer = setInterval(tick, POLL_MS);
  timer.unref?.();
  setTimeout(tick, 5000).unref?.();
}

function status() {
  return {
    configured: configured(),
    running: !!timer,
    paused_until: pausedUntil > Date.now() ? new Date(pausedUntil) : null,
    last_checked_at: lastTickAt,
    problem: lastProblem,
  };
}

module.exports = { startClaudia, tick, status, route, MODELS, claudiaUser };
