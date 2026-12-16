// The admin assistant: a chat with Claude that can look things up in the app.
//
// Admin-only (see routes/assistant.js). Read-only by design for now: the one
// tool it has is the same search the search box uses, scoped to the person
// asking, so it cannot see anything they could not already find themselves.
//
// The conversation lives in the browser, not the database. The server is
// handed the whole history back each turn and only ever appends to it — the
// model's earlier reasoning is tied to the exact conversation that produced
// it, so rewriting old turns would quietly throw that reasoning away.
const Anthropic = require('@anthropic-ai/sdk');
const globalSearch = require('./globalSearch');

// Sonnet for now: looking things up and answering is well within it. Move to
// Opus (claude-opus-5-5) once the assistant is given harder work.
//
// Starting a new conversation after changing this is cleanest: a conversation
// already open carries the old model's reasoning, which the new one ignores.
const MODEL = 'claude-sonnet-5-5';

// Kept identical between requests so the prompt cache holds. Anything that
// changes day to day (the date) goes into the user's turn instead.
const SYSTEM = `You are the assistant inside Dekker App, the field-service platform used by Dekker Group, a New Zealand trades business (heat pumps, ventilation, electrical, decking and fencing). You are talking to an admin of the business.

Context:
- Currency is NZD, GST is 15%. Dates are written DD/MM/YYYY.
- Jobs are numbered like JB01646, quotes like QT-0377.
- Roles in the app: admin, office (also sales/operations), field_tech (also subcontractor).

How to help:
- When a question is about a specific customer, job, quote, invoice or appointment, use the search_app tool to look it up rather than guessing. Search by a name, an address fragment or a reference number.
- If a search finds nothing, say so plainly and suggest what else to try.
- You can only read what search returns. You cannot change anything in the app; if asked to, explain where in the app the admin can do it themselves.
- Keep answers short and practical. Use plain NZ English.`;

const TOOLS = [
  {
    name: 'search_app',
    description:
      'Search Dekker App for customers, jobs, quotes, invoices and appointments. ' +
      'Accepts a name, company, phone number, site address fragment, or a reference ' +
      'such as "JB01646", "1646" or "QT-0377". Returns up to six matches of each kind.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    strict: true,
  },
];

// A runaway loop costs money and keeps a request open; a real question never
// needs anywhere near this many lookups.
const MAX_TOOL_ROUNDS = 8;

function client() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw Object.assign(new Error('ANTHROPIC_API_KEY is not configured on this server'), { status: 503 });
  return new Anthropic({ apiKey });
}

async function runTool(block, user) {
  try {
    if (block.name === 'search_app') {
      const query = typeof block.input?.query === 'string' ? block.input.query : '';
      const result = await globalSearch.search(query, user);
      return { type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(result) };
    }
    return { type: 'tool_result', tool_use_id: block.id, content: `Unknown tool: ${block.name}`, is_error: true };
  } catch (err) {
    console.error('[assistant] tool failed', block.name, err.message);
    return { type: 'tool_result', tool_use_id: block.id, content: 'The lookup failed on the server.', is_error: true };
  }
}

const todayNz = () => new Date().toLocaleDateString('en-NZ', {
  timeZone: 'Pacific/Auckland', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric',
});

// Runs one turn: appends the admin's message, lets Claude answer (looking
// things up as often as it needs), and returns the history with everything
// appended. `emit(event, data)` streams progress to the browser as it happens.
async function chat({ history, text, user, emit }) {
  const anthropic = client();
  const messages = [...history, {
    role: 'user',
    content: [{ type: 'text', text: `[Today is ${todayNz()}]\n\n${text}` }],
  }];

  for (let round = 0; ; round++) {
    const stream = anthropic.messages.stream({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      tools: TOOLS,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      cache_control: { type: 'ephemeral' },
      messages,
    });
    stream.on('text', delta => emit('text', { delta }));

    const message = await stream.finalMessage();
    messages.push({ role: 'assistant', content: message.content });

    if (message.stop_reason === 'refusal') {
      emit('notice', { message: 'Claude declined to answer that one. Try rewording the question.' });
      break;
    }
    if (message.stop_reason === 'max_tokens') {
      emit('notice', { message: 'The answer was cut off because it ran too long.' });
      break;
    }
    if (message.stop_reason !== 'tool_use') break;

    const calls = message.content.filter(b => b.type === 'tool_use');
    if (round >= MAX_TOOL_ROUNDS) {
      // Every tool_use still needs a result, or the next turn is rejected.
      messages.push({
        role: 'user',
        content: calls.map(b => ({ type: 'tool_result', tool_use_id: b.id, content: 'Lookup limit reached for this question.', is_error: true })),
      });
      emit('notice', { message: 'Stopped after too many lookups for one question.' });
      break;
    }
    for (const b of calls) emit('tool', { name: b.name, input: b.input });
    const results = await Promise.all(calls.map(b => runTool(b, user)));
    messages.push({ role: 'user', content: results });
  }

  return messages;
}

module.exports = { chat, MODEL };
