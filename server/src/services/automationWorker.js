// Runs the follow-up and aftercare automations every 10 minutes (Kyle,
// 28/12/2026). Each one checks its own switch in Settings › Automations and
// its own hours, so this only decides how often to look.
const EVERY = 10 * 60 * 1000;
let running = false;

async function runAll({ now = new Date() } = {}) {
  if (running) return null;
  running = true;
  const out = {};
  const step = async (name, fn) => {
    try { out[name] = await fn(); } catch (err) { console.error(`[automations] ${name} failed:`, err.message); }
  };
  try {
    await step('quote_nudges', () => require('./quoteFollowUps').runQuoteNudges({ now }));
    await step('quote_reminders', () => require('./quoteFollowUps').runQuoteReminders({ now }));
    await step('invoice_chaser', () => require('./invoiceChaser').runInvoiceChaser({ now }));
    await step('weekly_cash', () => require('./invoiceChaser').runWeeklyCash({ now }));
    await step('aftercare', () => require('./aftercare').runAftercare({ now }));
  } finally { running = false; }
  return out;
}

function startAutomations() {
  setTimeout(() => runAll(), 3 * 60 * 1000).unref();
  setInterval(() => runAll(), EVERY).unref();
}

module.exports = { runAll, startAutomations };
