// Says so when the nightly backup has stopped happening.
//
// GitHub emails about a backup that fails, but not about one it never starts —
// and on the first night it never started one. The silence looked exactly like
// success. So the app, which runs somewhere else entirely, checks for itself.
//
// The backup job (.github/workflows/db-backup.yml) leaves a small marker in the
// attachments bucket each time it finishes. Only the marker: this server has no
// access to the backups, so breaking into it does not reach them.
const pool = require('../db/pool');
const fileStore = require('./fileStore');
const { sendMail } = require('../utils/email');

const MARKER_KEY = 'backup-status/last-success';
const STATE_KEY = 'backup_watch';
const ALERT_EMAIL = process.env.BACKUP_ALERT_EMAIL || 'kyle@dekkergroup.co.nz';
const ACTIONS_URL = 'https://github.com/ksenglish/dekker-group/actions/workflows/db-backup.yml';

const HOUR = 60 * 60 * 1000;
// A backup at 2am one night and only the last, late-starting attempt the next
// can be 31 hours apart with nothing wrong.
const STALE_AFTER = 32 * HOUR;
const REPEAT_AFTER = 24 * HOUR;

const nzTime = at => new Date(at).toLocaleString('en-NZ', {
  timeZone: 'Pacific/Auckland', weekday: 'long', day: 'numeric', month: 'long',
  hour: 'numeric', minute: '2-digit',
});

async function loadState() {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key = $1', [STATE_KEY]);
  return rows[0]?.value || null;
}

async function saveState(state) {
  await pool.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [STATE_KEY, JSON.stringify(state)]
  );
}

function staleEmail({ lastSuccess, since, readError }) {
  const when = lastSuccess
    ? `The last successful backup was ${nzTime(lastSuccess)}.`
    : `No successful backup has been seen since checking began on ${nzTime(since)}.`;
  const lines = [
    when,
    'The Dekker App should be backed up every night. The app itself is still running; this is only about the backup copy.',
    readError
      ? 'The app also could not read the backup status just now, so the backups may be fine and the storage connection may be the problem.'
      : null,
    `What to do: open ${ACTIONS_URL} and click "Run workflow". If it goes green, nothing more is needed. If it fails, open the step with the red cross to see why.`,
    'This email repeats once a day until a backup succeeds.',
  ].filter(Boolean);
  return { subject: 'Dekker App: no successful backup for over a day', text: lines.join('\n\n') };
}

function recoveredEmail(lastSuccess) {
  return {
    subject: 'Dekker App: backups are working again',
    text: `A backup succeeded ${nzTime(lastSuccess)}. Nothing more is needed.`,
  };
}

const toHtml = text => `<div style="font-family:Arial,sans-serif;max-width:560px;font-size:15px;">${
  text.split('\n\n').map(p => `<p>${p.replace(ACTIONS_URL, `<a href="${ACTIONS_URL}">the backup page</a>`)}</p>`).join('')
}</div>`;

async function checkBackups(now = Date.now()) {
  if (!fileStore.isConfigured()) return 'no storage configured';

  const state = await loadState() || { since: new Date(now).toISOString() };

  // A marker that cannot be read leaves the last known time standing, so a
  // blip changes nothing and a lasting fault goes stale and is reported.
  let readError = null;
  try {
    const at = await fileStore.lastModified(MARKER_KEY);
    if (at) state.lastSuccess = at.toISOString();
  } catch (err) {
    readError = err;
    console.error('Backup watch could not read the marker:', err.message);
  }

  const age = now - Date.parse(state.lastSuccess || state.since);
  const stale = age > STALE_AFTER;
  let outcome = stale ? 'stale, already reported' : 'ok';

  // State is saved after the email, so one that fails to send is tried again
  // at the next check rather than counted as delivered.
  if (stale && (!state.alertedAt || now - Date.parse(state.alertedAt) >= REPEAT_AFTER)) {
    const mail = staleEmail({ ...state, readError });
    await sendMail({ to: ALERT_EMAIL, ...mail, html: toHtml(mail.text) });
    state.alertedAt = new Date(now).toISOString();
    outcome = 'alerted';
  } else if (!stale && state.alertedAt) {
    const mail = recoveredEmail(state.lastSuccess);
    await sendMail({ to: ALERT_EMAIL, ...mail, html: toHtml(mail.text) });
    delete state.alertedAt;
    outcome = 'recovered';
  }

  await saveState(state);
  if (outcome !== 'ok') console.log(`Backup watch: ${outcome}`);
  return outcome;
}

function startBackupWatch() {
  const run = () => checkBackups().catch(err =>
    console.error('Backup watch failed:', err.message));
  // After the other sweeps, so they are not all competing at startup.
  setTimeout(run, 150 * 1000).unref();
  setInterval(run, HOUR).unref();
}

module.exports = { startBackupWatch, checkBackups };
