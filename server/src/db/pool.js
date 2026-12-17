const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  // Managed Postgres and the proxies in front of it hang up idle connections
  // without telling the client, and a socket that has been quietly dropped is
  // indistinguishable from a live one until a query is sent down it — which is
  // where "Connection terminated unexpectedly" comes from. Keepalives hold the
  // socket open, and retiring idle clients well inside the server's own window
  // means the pool lets go of them before the far end does.
  keepAlive: true,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

// A client sitting idle in the pool can fail at any time — the database
// restarts, a proxy times it out, the network blips. That is a normal event,
// not a fatal one: pg discards the broken client and the next query gets a
// fresh one. Exiting here turned a single dropped connection into the whole
// API going down, which is exactly what happened.
pool.on('error', (err) => {
  console.error('Idle database client error (connection discarded):', err.message);
});

// ── The recycle bin ──────────────────────────────────────────────────────────
//
// A DELETE sent while a delete button's request is running goes with the
// settings that tell the recycle-bin triggers to keep a copy (see
// utils/recycleContext.js and migration 154). They are set on the very
// connection the DELETE runs on, and cleared straight after, so a pooled
// connection never carries them on to anybody else's query.
const recycle = require('../utils/recycleContext');

const SET = `SELECT set_config('dekker.delete_group', $1, false),
                    set_config('dekker.deleted_by', $2, false),
                    set_config('dekker.delete_action', $3, false)`;
const CLEAR = `SELECT set_config('dekker.delete_group', '', false),
                      set_config('dekker.deleted_by', '', false),
                      set_config('dekker.delete_action', '', false)`;

const textOf = q => (typeof q === 'string' ? q : q?.text);

function wrapClient(client) {
  if (client.__recycleWrapped) return client;
  const query = client.query.bind(client);
  client.query = function (q, ...rest) {
    const settings = recycle.settingsFor(textOf(q));
    // Callback-style calls and anything that isn't a delete go straight on.
    if (!settings || typeof rest[rest.length - 1] === 'function') return query(q, ...rest);
    return (async () => {
      await query(SET, settings);
      try { return await query(q, ...rest); }
      finally { await query(CLEAR).catch(() => {}); }
    })();
  };
  client.__recycleWrapped = true;
  return client;
}

const connect = pool.connect.bind(pool);
pool.connect = function (cb) {
  if (typeof cb === 'function') return connect((err, client, done) => cb(err, client && wrapClient(client), done));
  return connect().then(wrapClient);
};

const poolQuery = pool.query.bind(pool);
pool.query = function (q, ...rest) {
  if (!recycle.settingsFor(textOf(q)) || typeof rest[rest.length - 1] === 'function') return poolQuery(q, ...rest);
  // A delete in a delete button's request: on one connection of its own, so
  // the settings and the DELETE are sure to meet.
  return (async () => {
    const client = await pool.connect();
    try { return await client.query(q, ...rest); }
    finally { client.release(); }
  })();
};

module.exports = pool;
