// Which request a delete belongs to, for the recycle bin.
//
// A delete button's route runs inside run() (middleware/auth.js →
// requireDeleter / recycles). Every DELETE the database is sent while it
// runs goes with two session settings, set in db/pool.js, that tell the
// recycle-bin triggers to keep a copy and whose press it was. Any other
// delete the app does, outside a delete button, is left alone.
const { AsyncLocalStorage } = require('async_hooks');
const crypto = require('crypto');

const store = new AsyncLocalStorage();

function run(req, next) {
  store.run({
    groupId: crypto.randomUUID(),
    userId: req.user?.id || '',
    action: `${req.method} ${req.originalUrl || req.url}`.slice(0, 300),
  }, next);
}

// For a save that removes rows as part of rewriting a list (a job's or a
// quote's line items): the rows the person took out are deleted inside
// this, so they go to the bin, and the rewrite itself is not.
function within(req, fn) {
  return new Promise((resolve, reject) => {
    run(req, () => { Promise.resolve().then(fn).then(resolve, reject); });
  });
}

const current = () => store.getStore() || null;

// True while a delete is going to the bin: stored files are kept then, so
// that putting it back finds them where they were.
const active = () => !!store.getStore();

// The settings for one DELETE statement, or null outside a delete button.
const DELETE_SQL = /^\s*(WITH\b[\s\S]*?\)\s*)?DELETE\b/i;
function settingsFor(text) {
  const ctx = current();
  if (!ctx || typeof text !== 'string' || !DELETE_SQL.test(text)) return null;
  return [ctx.groupId, ctx.userId, ctx.action];
}

// The lines a list save takes out: in the table before, not sent back now.
function removedLines(before, items) {
  const kept = new Set((items || []).filter(i => i && i.description && i.id).map(i => String(i.id)));
  return before.map(r => r.id).filter(id => !kept.has(String(id)));
}

module.exports = { run, within, current, active, settingsFor, removedLines };
