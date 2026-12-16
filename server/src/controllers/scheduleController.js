const pool = require('../db/pool');
const { can } = require('../utils/permissions');
const { advanceJobStatusByLabel } = require('../utils/jobStatusFlow');
const { isSuperAdmin, SUPER_ADMIN_ONLY } = require('../middleware/auth');

const isSiteVisit       = l => l.includes('site visit');
const isScheduledInstall = l => l.includes('scheduled') && l.includes('install');

// Booking a sales appointment means a site visit is now on the calendar;
// booking an operations appointment means the install is now on the calendar.
//
// Forward only. This used to apply unconditionally, on the reasoning that a
// newly-booked appointment is the most current signal of where a job is at —
// but in practice it read the other way round: a job already under way would
// drop back to "Scheduled - Install" the moment a second installer was booked
// on, or a follow-up visit was added. The work hadn't un-started. Same for a
// job already invoiced or complete.
//
// advanceJobStatusByLabel is what quoting already uses, so booking and quoting
// now move a job through the pipeline by the same rule.
async function applyAppointmentStatus(jobId, appointmentType) {
  if (!jobId || (appointmentType !== 'sales' && appointmentType !== 'operations')) return;
  await advanceJobStatusByLabel(
    jobId,
    appointmentType === 'operations' ? isScheduledInstall : isSiteVisit
  );
}

// Booking someone onto a job's diary is the same act as putting them on the
// job — otherwise they'd have the appointment in their calendar while the job
// still listed someone else, and the job wouldn't show up in their own filters.
//
// Additive only: taking an appointment off, or moving it to someone else, does
// not remove anyone from the job. They may have other appointments on it, time
// logged against it, or forms they filled in, so that stays a deliberate edit
// on the job itself.
async function addToJobTeam(jobId, userId) {
  if (!jobId || !userId) return;
  await pool.query(
    'INSERT INTO job_technicians (job_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
    [jobId, userId]
  );
}

async function list(req, res) {
  const { from, to, tech, appointment_type, job } = req.query;
  const conditions = ['1=1'];
  const params = [];
  let p = 1;

  if (from) { conditions.push(`s.scheduled_date >= $${p}`); params.push(from); p++; }
  if (to)   { conditions.push(`s.scheduled_date <= $${p}`); params.push(to);   p++; }
  if (tech) { conditions.push(`s.user_id = $${p}`);         params.push(tech); p++; }
  if (appointment_type) { conditions.push(`s.appointment_type = $${p}`); params.push(appointment_type); p++; }
  if (job)  { conditions.push(`s.job_id = $${p}`);          params.push(job);  p++; }

  // You see your own appointments — unless you've been given the whole
  // team's diary, or you're looking at one job's full schedule (the job's
  // Schedule tab), which anyone on the job should see in full.
  if (!job && !can(req.user, 'schedule.all')) {
    conditions.push(`s.user_id = $${p}`);
    params.push(req.user.id); p++;
  }

  try {
    const { rows } = await pool.query(
      `SELECT s.*,
              j.job_number, j.external_ref, j.type AS job_type, j.status, j.description,
              c.name AS customer_name,
              COALESCE(cs.address, j.site_address) AS site_address,
              u.name AS tech_name
       FROM schedules s
       JOIN jobs j ON j.id = s.job_id
       LEFT JOIN customers c ON c.id = j.customer_id
       LEFT JOIN customer_sites cs ON cs.id = j.site_id
       JOIN users u ON u.id = s.user_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY s.scheduled_date, s.start_time`,
      params
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
}

async function create(req, res) {
  const { job_id, user_id, scheduled_date, start_time, end_time, appointment_type, notes } = req.body;
  if (!job_id || !user_id || !scheduled_date) {
    return res.status(400).json({ error: 'job_id, user_id and scheduled_date are required' });
  }
  if (appointment_type && !['sales', 'operations'].includes(appointment_type)) {
    return res.status(400).json({ error: 'appointment_type must be "sales" or "operations"' });
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO schedules (job_id, user_id, scheduled_date, start_time, end_time, appointment_type, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [job_id, user_id, scheduled_date, start_time || null, end_time || null, appointment_type || null, notes || null]
    );
    await addToJobTeam(job_id, user_id);
    if (appointment_type) {
      await applyAppointmentStatus(job_id, appointment_type);
    } else {
      // No type given — fall back to the old, more conservative behaviour of
      // just getting a brand-new job off 'new'.
      await pool.query(
        `UPDATE jobs SET status='scheduled', updated_at=NOW() WHERE id=$1 AND status='new'`,
        [job_id]
      );
    }
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
}

// Partial update — only fields present in the body are changed. Used for the
// edit form, drag/resize on the calendar, and the notes-only save from the
// appointment detail popup, each of which sends a different subset of fields.
async function update(req, res) {
  const { user_id, scheduled_date, start_time, end_time, appointment_type, notes } = req.body;
  if (appointment_type && !['sales', 'operations'].includes(appointment_type)) {
    return res.status(400).json({ error: 'appointment_type must be "sales" or "operations"' });
  }
  try {
    const { rows: existingRows } = await pool.query('SELECT * FROM schedules WHERE id=$1', [req.params.id]);
    if (!existingRows[0]) return res.status(404).json({ error: 'Appointment not found' });
    const existing = existingRows[0];
    const merged = {
      user_id:          user_id          !== undefined ? user_id                    : existing.user_id,
      scheduled_date:   scheduled_date   !== undefined ? scheduled_date             : existing.scheduled_date,
      start_time:       start_time       !== undefined ? (start_time || null)       : existing.start_time,
      end_time:         end_time         !== undefined ? (end_time || null)         : existing.end_time,
      appointment_type: appointment_type !== undefined ? (appointment_type || null) : existing.appointment_type,
      notes:            notes            !== undefined ? (notes || null)            : existing.notes,
    };
    const { rows } = await pool.query(
      `UPDATE schedules SET user_id=$1, scheduled_date=$2, start_time=$3, end_time=$4, appointment_type=$5, notes=$6
       WHERE id=$7 RETURNING *`,
      [merged.user_id, merged.scheduled_date, merged.start_time, merged.end_time, merged.appointment_type, merged.notes, req.params.id]
    );
    // Reassigning an appointment puts the new person on the job, same as
    // booking one does.
    if (merged.user_id !== existing.user_id) {
      await addToJobTeam(existing.job_id, merged.user_id);
    }
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
}

async function remove(req, res) {
  try {
    // Deleting an appointment is a super admin's. The one exception is the
    // re-assign window taking a person off a booking that stays on the
    // calendar: somebody else is still booked on that job that day (the day
    // it was moved to, when the same edit moved it), so this changes who is
    // going rather than removing the visit.
    if (!isSuperAdmin(req.user)) {
      const movedTo = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : null;
      const { rows } = req.query.reassign === '1'
        ? await pool.query(
            `SELECT 1 FROM schedules s
               JOIN schedules o ON o.job_id = s.job_id AND o.id <> s.id
                AND o.scheduled_date = COALESCE($2::date, s.scheduled_date)
              WHERE s.id = $1 LIMIT 1`, [req.params.id, movedTo])
        : { rows: [] };
      if (!rows[0]) return res.status(403).json({ error: SUPER_ADMIN_ONLY });
    }
    await pool.query('DELETE FROM schedules WHERE id=$1', [req.params.id]);
    res.json({ message: 'Removed' });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
}

// Drag-to-reschedule: updates job due_date and any schedule entries
async function reschedule(req, res) {
  const { date } = req.body;
  if (!date) return res.status(400).json({ error: 'date is required' });
  try {
    await pool.query(
      'UPDATE jobs SET due_date=$1, updated_at=NOW() WHERE id=$2',
      [date, req.params.jobId]
    );
    await pool.query(
      'UPDATE schedules SET scheduled_date=$1 WHERE job_id=$2',
      [date, req.params.jobId]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
}

module.exports = { list, create, update, remove, reschedule };
