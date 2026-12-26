const pool = require('../db/pool');
const invoiceDoc = require('../services/invoiceDocument');
const { findJobType } = require('../services/jobTypes');
const { emailInvoice, EmailError } = require('../services/invoiceEmail');
const { logActivity } = require('../utils/activity');
const { onJobStatusChanged } = require('../utils/jobCompleteNotify');
const { appUrl } = require('../utils/appUrl');
const xero = require('../utils/xero');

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
    // Out of draft here: approved in Xero too, if it's there as a draft.
    if (rows[0] && (status === 'sent' || status === 'paid')) {
      await require('../services/invoiceXeroStatus').approveInXero(rows[0].id).catch(() => {});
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
    await require('../services/invoiceXeroStatus').approveInXero(req.params.id).catch(() => {});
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
      // What was read and edited in the compose box, if anything; else the
      // default template (services/invoiceEmail.js).
      const { subject, body } = req.body || {};
      await emailInvoice(req.params.id, {
        userId: req.user?.id,
        subject: typeof subject === 'string' ? subject.trim().slice(0, 500) : '',
        body: typeof body === 'string' ? body.slice(0, 20000) : '',
      });
    } catch (err) {
      if (err instanceof EmailError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
    res.json({ message: 'Invoice sent' });
  } catch (err) { console.error(err); res.status(500).json({ error: err.message || 'Email failed' }); }
}

// Deleting a draft (Kyle, 23/12/2026). Only a draft: once an invoice has gone
// to the customer it stays on record, and is marked cancelled instead.
//
// A draft pushed to Xero is deleted in Xero first, so Xero isn't left full of
// drafts the app no longer has. If Xero can't be reached, or has approved it
// since, nothing is deleted here either, and the reason is given. The app's
// copy goes to the recycle bin (the route runs as a delete button).
const xeroStatusOf = err => err?.response?.statusCode || err?.statusCode || err?.status;
async function remove(req, res) {
  try {
    const { rows: [inv] } = await pool.query(
      `SELECT i.id, i.status, i.job_id, i.xero_invoice_id,
              EXISTS (SELECT 1 FROM invoice_payments p WHERE p.invoice_id = i.id) AS has_payments
         FROM invoices i WHERE i.id = $1`, [req.params.id]);
    if (!inv) return res.status(404).json({ error: 'Invoice not found' });
    if (inv.status !== 'draft') {
      return res.status(409).json({ error: 'Only a draft invoice can be deleted. This one has gone out, so it stays on record: mark it Cancelled instead.' });
    }
    if (inv.has_payments) {
      return res.status(409).json({ error: 'This draft has payments recorded against it. Remove those first.' });
    }

    let xeroResult = null;
    if (inv.xero_invoice_id) {
      let existing = null;
      try {
        existing = await xero.getInvoice(inv.xero_invoice_id);
      } catch (err) {
        if (xeroStatusOf(err) !== 404) {
          console.error('[invoices] delete: could not read the Xero invoice:', err.message || err);
          return res.status(502).json({ error: "Couldn't reach Xero to delete its copy of this draft, so nothing was deleted. Check Xero is connected in Settings › Integrations and try again." });
        }
      }
      const status = String(existing?.status || '').toUpperCase();
      if (!existing || status === 'DELETED' || status === 'VOIDED') {
        xeroResult = 'already gone';
      } else if (status === 'DRAFT' || status === 'SUBMITTED') {
        try {
          await xero.deleteDraftInvoice(inv.xero_invoice_id);
          xeroResult = 'deleted';
        } catch (err) {
          console.error('[invoices] delete: Xero refused:', err.message || err);
          return res.status(502).json({ error: "Xero didn't delete its copy of this draft, so nothing was deleted here either. Try again, or delete it in Xero first." });
        }
      } else {
        return res.status(409).json({ error: `This invoice is ${status.toLowerCase()} in Xero, so it can't be deleted from here. Void it in Xero first, then delete it here.` });
      }
    }

    await pool.query('DELETE FROM invoices WHERE id = $1', [inv.id]);
    // Making the invoice moved the job on to Invoiced. With no invoice left on
    // it, it isn't, so it goes back to In progress.
    if (inv.job_id) {
      await pool.query(
        `UPDATE jobs SET status = 'in_progress', updated_at = NOW()
          WHERE id = $1 AND status = 'invoiced'
            AND NOT EXISTS (SELECT 1 FROM invoices WHERE job_id = $1 AND status <> 'cancelled')`, [inv.job_id]);
    }
    await logActivity({ type: 'invoice_deleted', entity_type: 'invoice', entity_id: inv.id, user_id: req.user?.id,
      message: `Draft invoice deleted${xeroResult === 'deleted' ? ', and its draft in Xero' : ''}` }).catch(() => {});
    res.json({ message: 'Deleted', xero: xeroResult });
  } catch (err) {
    console.error('[invoices] delete failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
}

module.exports = { list, get, update, markPaid, downloadPdf, sendEmail, remove };
