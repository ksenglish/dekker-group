// The admin assistant: a chat with Claude that can look things up in the app.
//
// Admin-only (see routes/assistant.js). Read-only by design for now. Its tools
// are the same search the search box uses (scoped to the person asking), and
// the supplier-invoice spend lookups from services/spend, which only an admin
// could open anyway.
//
// The conversation lives in the browser, not the database. The server is
// handed the whole history back each turn and only ever appends to it — the
// model's earlier reasoning is tied to the exact conversation that produced
// it, so rewriting old turns would quietly throw that reasoning away.
const Anthropic = require('@anthropic-ai/sdk');
const globalSearch = require('./globalSearch');
const spend = require('./spend');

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
- For any question about what the business spent — on a category, at a supplier, or on a particular kind of thing (tyres, coffees, printer ink, anything) — use search_spend. It reads every line on every scanned supplier invoice and credit note, and filters by words in the description, category, supplier and date, in any combination. Call list_spend_categories first if you need the exact category names.
- To find a kind of thing, give several short word stems that would appear on an invoice or receipt line, including the common ways it is written (coffees: "coffee", "flat white", "latte", "cappuccino", "long black"; tyres: "tyre", "tire"). Where the thing is mostly bought under one category or from particular suppliers, a second search by category or supplier can catch lines whose wording you did not guess.
- Check the matched lines before you total them: leave out any that are clearly not what was asked about, and say what you left out. Spend figures exclude GST; say so when you give a total. Credit notes count as negative.
- New Zealand's financial year runs 1 April to 31 March. "This year" usually means the current financial year unless the admin says calendar year; say which you used.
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
  {
    name: 'list_spend_categories',
    description:
      'List the spend categories that used-up supplier invoice lines are filed under, ' +
      'such as "Consumables" or "Expenses › Vehicle".',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'search_spend',
    description:
      'Search and total the lines on scanned supplier invoices and credit notes for a date range. ' +
      'Filter by words in the line description, by spend category, by supplier, or any mix. ' +
      'Returns the total excluding GST, a month-by-month total, and the matching lines ' +
      '(date, supplier, description, amount, and where each was filed).',
    input_schema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Start date, YYYY-MM-DD, inclusive.' },
        to: { type: 'string', description: 'End date, YYYY-MM-DD, inclusive.' },
        terms: {
          type: 'array', items: { type: 'string' },
          description: 'Words to look for in line descriptions; a line matches if it contains any of them. Empty for no text filter.',
        },
        category: {
          type: ['string', 'null'],
          description: 'A spend category name or path, e.g. "Vehicle" or "Expenses › Vehicle". Includes its sub-categories. Null for any.',
        },
        supplier: { type: ['string', 'null'], description: 'Part of a supplier name, or null for any.' },
      },
      required: ['from', 'to', 'terms', 'category', 'supplier'],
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
    if (block.name === 'list_spend_categories') {
      const cats = await spend.categories();
      return { type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(cats.map(c => c.path)) };
    }
    if (block.name === 'search_spend') {
      const { from, to, terms, category, supplier } = block.input || {};
      let categoryId = null;
      if (category) {
        const found = await spend.findByName(category);
        if (!found) {
          const names = (await spend.categories()).map(c => c.path);
          return {
            type: 'tool_result', tool_use_id: block.id, is_error: true,
            content: `No spend category called "${category}". The categories are: ${names.join(', ')}.`,
          };
        }
        categoryId = found.id;
      }
      try {
        const result = await spend.searchLines({ from, to, terms: terms || [], categoryId, supplier });
        return { type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(result) };
      } catch (err) {
        if (err.status === 400) return { type: 'tool_result', tool_use_id: block.id, content: err.message, is_error: true };
        throw err;
      }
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
