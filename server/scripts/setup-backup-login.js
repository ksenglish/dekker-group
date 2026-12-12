/**
 * Creates (or resets) the read-only database login the nightly backup uses.
 *
 *   1. Render → dekker-group-db → Connect → External → copy the
 *      External Database URL.
 *   2. node server/scripts/setup-backup-login.js
 *
 * Reads that URL from the clipboard and puts the finished BACKUP_DATABASE_URL
 * back on the clipboard, ready to paste into GitHub. Neither is ever printed.
 *
 * Running it again gives the login a new password, so the GitHub secret has to
 * be replaced with the new value.
 */
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { Client } = require('pg');

const ROLE = 'backup_reader';

function clientFor(url) {
  const u = new URL(url);
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  // sslmode in the URL would override the ssl option below.
  u.searchParams.delete('sslmode');
  return new Client({
    connectionString: u.toString(),
    ssl: local ? false : { rejectUnauthorized: false }, // as db/pool.js connects
    connectionTimeoutMillis: 20000,
  });
}

async function withClient(url, fn) {
  const client = clientFor(url);
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}

async function setupBackupLogin(ownerUrl) {
  const password = crypto.randomBytes(24).toString('hex'); // hex: safe in SQL and in a URL

  await withClient(ownerUrl, async (db) => {
    await db.query('BEGIN');
    const { rowCount } = await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [ROLE]);
    await db.query(`${rowCount ? 'ALTER' : 'CREATE'} ROLE ${ROLE} LOGIN PASSWORD '${password}'`);
    // Not GRANT pg_read_all_data: from Postgres 16 only someone holding admin
    // rights on that role can give it out. The owner of the tables can always
    // grant these.
    await db.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
    await db.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
    await db.query(`GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);
    // Tables added by future migrations, which run as this same owner.
    await db.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${ROLE}`);
    await db.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO ${ROLE}`);
    await db.query('COMMIT');
  });

  const u = new URL(ownerUrl);
  u.username = ROLE;
  u.password = password;
  const backupUrl = u.toString();

  // Sign in as the new login and prove it reads everything and writes nothing.
  const tables = await withClient(backupUrl, async (db) => {
    const { rows } = await db.query(`
      SELECT c.relname AS name,
             CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(c.oid, 'SELECT')
                  ELSE has_table_privilege(c.oid, 'SELECT') END AS can_read,
             c.relkind <> 'S'
               AND has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE') AS can_write,
             c.relkind IN ('r', 'p') AS is_table
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND n.nspname NOT LIKE 'pg_toast%'
         AND c.relkind IN ('r', 'p', 'v', 'm', 'S')`);
    const unreadable = rows.filter(r => !r.can_read).map(r => r.name);
    const writable = rows.filter(r => r.can_write).map(r => r.name);
    if (unreadable.length) throw new Error(`The new login cannot read: ${unreadable.join(', ')}`);
    if (writable.length) throw new Error(`The new login can write to: ${writable.join(', ')}`);
    return rows.filter(r => r.is_table).length;
  });

  return { backupUrl, tables };
}

function readClipboard() {
  return execFileSync('powershell', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], { encoding: 'utf8' }).trim();
}

function checkUrl(text) {
  let u;
  try { u = new URL(text); } catch { u = null; }
  if (!u || !/^postgres(ql)?:$/.test(u.protocol)) {
    return 'The clipboard does not hold a database URL. In Render, open dekker-group-db → Connect → External, copy the External Database URL, then run this again.';
  }
  if (u.username === ROLE) {
    return 'The clipboard already holds the finished backup URL. Paste it into GitHub. To start over, copy the External Database URL from Render first.';
  }
  if (!u.hostname.endsWith('.render.com')) {
    return 'That looks like the Internal Database URL, which only works inside Render. Copy the External one and run this again.';
  }
  return null;
}

async function main() {
  const url = readClipboard();
  const problem = checkUrl(url);
  if (problem) { console.error(problem); process.exitCode = 1; return; }
  console.log('Connecting to the Render database…');
  const { backupUrl, tables } = await setupBackupLogin(url);
  execFileSync('clip', { input: backupUrl });
  console.log(`Done. The "${ROLE}" login can read all ${tables} tables and cannot change any of them.`);
  console.log('Your BACKUP_DATABASE_URL is on the clipboard. Paste it into the GitHub secret now,');
  console.log('before copying anything else.');
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Did not finish: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { setupBackupLogin, checkUrl };
