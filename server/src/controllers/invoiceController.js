const pool = require('../db/pool');
const invoiceDoc = require('../services/invoiceDocument');
const { findJobType } = require('../services/jobTypes');
const { emailInvoice, EmailError } = require('../services/invoiceEmail');
const { logActivity } = require('../utils/activity');
const { onJobStatusChanged } = require('../utils/jobCompleteNotify');
const { appUrl } = require('../utils/appUrl');

async function list(req, res) {
  const { status, customer, job } = req.query;
  const conditions = [];
  const params = [];
  let p = 1;
  if (status === 'overdue') {
    conditions.push(`i.status NOT IN ('paid','cancelled') AND i.due_date < CURRENT_DATE`);
  } else if (status === 'unpaid') {
    conditions.push(`i.status NOT IN ('paid','cancelled') AND (i.due_date IS NULL OR i.due_date >= CURRENT_DATE)`);
  } else if (status) {
    conditions.push(`i.status = $${p}`); params.push(status); p++;
  }
  if (customer) { conditions.push(`i.customer_id = $${p}`); params.push(customer); p++; }
  if (job)      { conditions.push(`i.job_id = $${p}`);      params.push(job);      p++; }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  try {
    const { rows } = await pool.query(
      `SELECT i.*, c.name AS customer_name, j.job_number, j.external_ref,
              (i.status NOT IN ('paid','cancelled') AND i.due_date < CURRENT_DATE) AS is_overdue,
              COALESCE((SELECT SUM(amount) FROM invoice_payments WHERE invoice_id=i.id), 0) AS paid_amount
       FROM invoices i
       LEFT JOIN customers c ON c.id = i.customer_id
       LEFT JOIN jobs j ON j.id = i.job_id
       ${where} ORDER BY i.created_at DESC`,
      params
    );
    res.json(rows);
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
}

async function get(req, res) {
  try {
    const found = await invoiceDoc.current(req.params.id);
    if (!found) return res.status(404).json({ error: 'Invoice not found' });
    const { inv, items } = found;
    // lines_frozen: it has gone out, and its lines no longer follow the job.
    // The job type's Xero sales account, which the invoice uses unless one is
    // chosen on it (routes/invoices.js push-to-xero).
    const jobType = await findJobType(inv.job_type).catch(() => null);
    res.json({ ...inv, line_items: items, lines_frozen: Array.isArray(inv.line_items_snapshot),
      job_type_sales_account: jobType?.xero_sales_account_code || null });
  } catch (err) { console.error('[invoices] get failed:', err.message); res.status(500).json({ error: 'Server error' }); }
}

async function update(req, res) {
  const { status, due_date, notes } = req.body;
  try {
    // Marking it sent by hand (it went out some other way) fixes its lines
    // the same as emailing it does.
    if (status === 'sent' || status === 'paid') {
      const found = await invoiceDoc.current(req.params.id);
      if (found) await invoiceDoc.freeze(found.inv, found.items);
    }
    const paidAt = status === 'paid' ? 'NOW()' : 'NULL';
    const { rows } = await pool.query(
      `UPDATE invoices SET status=$1, due_date=$2, notes=$3, paid_at=${paidAt}, updated_at=NOW() WHERE id=$4 RETURNING *`,
      [status, due_date || null, notes ?? null, req.params.id]
    );
    // Out of draft by hand counts as approved: a final invoice drafted with
    // its deposit unpaid now voids that deposit (services/quoteAcceptance.js).
    if ((status === 'sent' || status === 'paid') && rows[0]?.void_deposit_on_approval) {
      await require('../services/quoteAcceptance').onFinalApproved(rows[0].id).catch(err =>
        console.error('[invoices] voiding the unpaid deposit failed:', err.message));
    }
    // A deposit paid is the start of the job, not the end of it.
    if (status === 'paid' && !rows[0]?.is_deposit) {
      await pool.query(`UPDATE jobs SET status='complete', updated_at=NOW() WHERE id=$1`, [rows[0].job_id]);
      await logActivity({ type: 'invoice_paid', entity_type: 'invoice', entity_id: rows[0].id, user_id: req.user?.id,
        message: `Invoice ${rows[0].invoice_number ? `INV-${String(rows[0].invoice_number).padStart(4,'0')}` : `INV-${rows[0].id.slice(0,8).toUpperCase()}`} marked as paid ($${(rows[0].total/100).toFixed(2)})` });
      // Paying the invoice finishes the job, so the office hears about it the
      // same way as a job finished by hand.
      onJobStatusChanged({ jobId: rows[0].job_id, status: 'complete', actor: req.user });
    }
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
}

async function markPaid(req, res) {
  try {
    const found = await invoiceDoc.current(req.params.id);
    if (!found) return res.status(404).json({ error: 'Invoice not found' });
    await invoiceDoc.freeze(found.inv, found.items);
    const { rows } = await pool.query(
      `UPDATE invoices SET status='paid', paid_at=NOW(), updated_at=NOW() WHERE id=$1 RETURNING *`,
      [req.params.id]
    );
    // A deposit paid is the start of the job, not the end of it.
    if (rows[0].is_deposit) return res.json(rows[0]);
    if (rows[0].job_id) await pool.query(`UPDATE jobs SET status='complete', updated_at=NOW() WHERE id=$1`, [rows[0].job_id]);
    res.json(rows[0]);
    onJobStatusChanged({ jobId: rows[0].job_id, status: 'complete', actor: req.user });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
}

async function downloadPdf(req, res) {
  try {
    const found = await invoiceDoc.current(req.params.id);
    if (!found) return res.status(404).json({ error: 'Not found' });
    const { buffer, filename } = await invoiceDoc.pdf(found.inv, found.items);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${filename}"` });
    res.send(buffer);
  } catch (err) { console.error(err); res.status(500).json({ error: 'PDF generation failed' }); }
}


async function sendEmail(req, res) {
  try {
    // The email itself is services/invoiceEmail.js, shared with the deposit
    // invoice sent when a quote is accepted.
    try {
      await emailInvoice(req.params.id, { userId: req.user?.id });
    } catch (err) {
      if (err instanceof EmailError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
    res.json({ message: 'Invoice sent' });
  } catch (err) { console.error(err); res.status(500).json({ error: err.message || 'Email failed' }); }
}

module.exports = { list, get, update, markPaid, downloadPdf, sendEmail };
