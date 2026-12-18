// Claudia's notes: one short page of lasting rules and preferences, written
// by her (the update_notes tool) and read by her on every request. Kept to a
// hard size limit so it stays a page and every request stays cheap: a
// rewrite that is too long is refused, and she is told to tighten it.
const pool = require('../../db/pool');

const LIMIT = 3000; // characters: about a page, roughly 750 tokens

async function get() {
  const { rows: [row] } = await pool.query('SELECT content, updated_at FROM claudia_notes WHERE id = 1');
  return row || { content: '', updated_at: null };
}

// The notes as they go into her instructions.
async function forPrompt() {
  try {
    const { content } = await get();
    return content.trim();
  } catch (err) {
    // Missing table (migration not run yet) or a database blip: she works
    // without her notes rather than not at all.
    console.error('[claudia] could not read her notes:', err.message);
    return '';
  }
}

// Replaces the whole page. Returns { ok, error? }.
async function save(content, { reason, requestId, askedBy } = {}) {
  const text = String(content || '').replace(/\r\n/g, '\n').trim();
  if (text.length > LIMIT) {
    return { ok: false, error: `Too long: ${text.length} characters, and the limit is ${LIMIT}. Merge, shorten or drop older points, then save the whole page again.` };
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [cur] } = await client.query('SELECT content FROM claudia_notes WHERE id = 1 FOR UPDATE');
    if (cur && cur.content === text) {
      await client.query('ROLLBACK');
      return { ok: true, unchanged: true };
    }
    await client.query(
      `INSERT INTO claudia_notes (id, content, updated_at) VALUES (1, $1, NOW())
       ON CONFLICT (id) DO UPDATE SET content = EXCLUDED.content, updated_at = NOW()`, [text]);
    await client.query(
      'INSERT INTO claudia_notes_history (content, reason, request_id, asked_by) VALUES ($1, $2, $3, $4)',
      [text, reason ? String(reason).slice(0, 500) : null, requestId || null, askedBy || null]);
    await client.query('COMMIT');
    return { ok: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function history(limit = 30) {
  const { rows } = await pool.query(
    `SELECT h.id, h.content, h.reason, h.changed_at, h.request_id, u.name AS asked_by_name
       FROM claudia_notes_history h LEFT JOIN users u ON u.id = h.asked_by
      ORDER BY h.changed_at DESC, h.id DESC LIMIT $1`, [limit]);
  return rows;
}

module.exports = { LIMIT, get, forPrompt, save, history };
