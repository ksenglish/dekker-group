// The email Claudia sends the person who asked, once she has dealt with their
// request: what she did, what she said, and a link straight to it.
//
// The reply is already on the job and on their To-Do List; the email is so
// they hear about it without having to go and look. It is best-effort: a mail
// server being down must never undo or repeat the work, so failures are logged
// and nothing more.
const pool = require('../../db/pool');
const { sendMail } = require('../../utils/email');

const appUrl = () => (process.env.CLIENT_URL || '').replace(/\/$/, '');

const escapeHtml = s => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const jobLabel = j => (j.external_ref
  ? j.external_ref
  : j.job_number != null ? 'JB' + String(j.job_number).padStart(5, '0') : 'the job');

const SUBJECTS = {
  done: 'Claudia has actioned your request',
  failed: 'Claudia couldn\'t finish your request',
  paused: 'Claudia is paused',
};

const INTROS = {
  done: 'I\'ve actioned your request.',
  failed: 'I couldn\'t finish your request, so it needs somebody to take it from here.',
  paused: 'I haven\'t got to your request yet: I\'m paused for now.',
};

const paragraphs = text => String(text || '').trim().split(/\n{2,}/)
  .map(p => `<p style="margin:0 0 10px;">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');

// Builds the email. Kept apart from the sending so it can be checked on its own.
function buildEmail({ kind = 'done', askerName, request, reply, actions = [], job, customerName }) {
  const label = job ? jobLabel(job) : null;
  const title = String(request || 'your request').split('\n')[0].trim().slice(0, 120) || 'your request';
  const base = appUrl();
  const link = base ? (job ? `${base}/jobs/${job.id}` : `${base}/todos`) : null;
  const linkText = job ? `Open ${label}` : 'Open your To-Do List';
  const did = actions.filter(a => a.ok && a.summary).map(a => String(a.summary));
  const where = label ? ` (${label}${customerName ? ` — ${customerName}` : ''})` : '';

  const subject = `${SUBJECTS[kind] || SUBJECTS.done}: ${title}${where}`.slice(0, 200);
  const first = String(askerName || '').split(' ')[0];

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;color:#1e293b;">
      <p style="margin:0 0 12px;">Hi${first ? ` ${escapeHtml(first)}` : ''},</p>
      <p style="margin:0 0 12px;">${INTROS[kind] || INTROS.done}</p>
      <p style="margin:0 0 4px;color:#64748b;font-size:13px;">You asked${label ? ` on <strong>${escapeHtml(label)}</strong>${customerName ? ` for ${escapeHtml(customerName)}` : ''}` : ''}:</p>
      <div style="border-left:3px solid #cbd5e1;padding:2px 0 2px 10px;margin:0 0 16px;color:#475569;">${paragraphs(request)}</div>
      ${did.length ? `
      <p style="margin:0 0 4px;color:#64748b;font-size:13px;">What I did:</p>
      <ul style="margin:0 0 16px;padding-left:20px;">${did.map(d => `<li>${escapeHtml(d)}</li>`).join('')}</ul>` : ''}
      <p style="margin:0 0 4px;color:#64748b;font-size:13px;">My reply:</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 12px 2px;">${paragraphs(reply)}</div>
      ${link ? `<p style="margin:20px 0 0;"><a href="${link}">${escapeHtml(linkText)}</a></p>` : ''}
      <p style="margin:20px 0 0;color:#94a3b8;font-size:12px;">Claudia, Dekker App</p>
    </div>`;

  const text = [
    `Hi${first ? ` ${first}` : ''},`,
    '',
    INTROS[kind] || INTROS.done,
    '',
    `You asked${label ? ` on ${label}${customerName ? ` for ${customerName}` : ''}` : ''}:`,
    String(request || '').trim(),
    ...(did.length ? ['', 'What I did:', ...did.map(d => `- ${d}`)] : []),
    '',
    'My reply:',
    String(reply || '').trim(),
    ...(link ? ['', `${linkText}: ${link}`] : []),
  ].join('\n');

  return { subject, html, text };
}

// Sends it to the person who asked. Returns the address written to, or null.
async function sendDoneEmail({ kind, request, reply, actions, claudiaId }) {
  try {
    if (!request.requested_by || request.requested_by === claudiaId) return null;
    const { rows: [asker] } = await pool.query(
      'SELECT name, email, is_active FROM users WHERE id = $1', [request.requested_by]);
    if (!asker?.email || asker.is_active === false) return null;

    let job = null;
    let customerName = null;
    if (request.job_id) {
      const { rows: [j] } = await pool.query(
        `SELECT j.id, j.job_number, j.external_ref, c.name AS customer_name
           FROM jobs j LEFT JOIN customers c ON c.id = j.customer_id WHERE j.id = $1`, [request.job_id]);
      if (j) { job = j; customerName = j.customer_name; }
    }

    const mail = buildEmail({
      kind, askerName: asker.name, request: request.request_text, reply, actions, job, customerName,
    });
    await sendMail({ to: asker.email, ...mail });
    return asker.email;
  } catch (err) {
    console.error('[claudia] could not email the person who asked:', err.message);
    return null;
  }
}

module.exports = { buildEmail, sendDoneEmail };
