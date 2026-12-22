// Repeat jobs, and copying a job.
//
// A job marked "recurring" makes its next visit when it is completed. Lawn
// mowing is the case this was built for (Kyle, 22/12/2026): once a mow is
// done, the next one should be in the diary a fortnight later without anybody
// booking it. So the next job:
//   - is a copy of this one: customer, site, type, description, team, and
//     the job's line items (so it can be invoiced the same way);
//   - is due one interval after this visit, keeping the cadence: from the
//     date it was booked for, not the day somebody got round to ticking it
//     off (but never in the past);
//   - for the short repeats (weekly to monthly) is booked into the diary with
//     the same people at the same times as this visit's operations bookings,
//     or, with none, the job's operations person (lead tech, else an
//     operations member of the team). The office moves or reassigns it in the
//     diary like any other booking. The longer ones
//     (quarterly and up) get the due date only, as before: a time months out
//     is a guess, and the office books those when they come up;
//   - is itself recurring, so the chain carries on until somebody unticks
//     "Recurring" on the upcoming job (or deletes it).
//
// A job is repeated once only (jobs.repeated_job_id), however many times it
// is moved to Complete or saved.
const pool = require('../db/pool');
const { advanceJobStatusByLabel } = require('../utils/jobStatusFlow');
// Required when used: jobFormController pulls in more than this needs at load.
const attachForms = (db, jobId, type) => require('../controllers/jobFormController').attachDefaultForms(db, jobId, type);

const DAYS = { weekly: 7, fortnightly: 14, four_weekly: 28 };
const MONTHS = { monthly: 1, quarterly: 3, biannual: 6, annual: 12 };
const BOOKS_DIARY = new Set(['weekly', 'fortnightly', 'four_weekly', 'monthly']);
const INTERVALS = [...Object.keys(DAYS), ...Object.keys(MONTHS)];

const ZONE = process.env.BUSINESS_TIMEZONE || 'Pacific/Auckland';
const todayNz = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date());

// 'YYYY-MM-DD' plus one interval, worked on the calendar date alone so no
// time zone can shift it a day.
function addInterval(ymd, interval) {
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (DAYS[interval]) dt.setUTCDate(dt.getUTCDate() + DAYS[interval]);
  else {
    const months = MONTHS[interval] || 12;
    const day = dt.getUTCDate();
    dt.setUTCDate(1);
    dt.setUTCMonth(dt.getUTCMonth() + months);
    // 31 January plus a month is the last day of February, not 3 March.
    const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
    dt.setUTCDate(Math.min(day, last));
  }
  return dt.toISOString().slice(0, 10);
}

const ymdOf = v => (v instanceof Date
  ? new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(v)
  : String(v).slice(0, 10));

// The job's own lines (not a quote's), copied onto another job.
async function copyLines(db, fromJobId, toJobId) {
  await db.query(
    `INSERT INTO line_items (job_id, description, quantity, unit_price, product_id, product_name, unit_cost_cents, unit_cost_overridden, created_at)
     SELECT $2, description, quantity, unit_price, product_id, product_name, unit_cost_cents, unit_cost_overridden,
            NOW() + (ROW_NUMBER() OVER (ORDER BY created_at, id)) * INTERVAL '1 millisecond'
       FROM line_items WHERE job_id = $1 AND quote_id IS NULL`,
    [fromJobId, toJobId]);
}

async function copyTeam(db, fromJobId, toJobId) {
  await db.query(
    `INSERT INTO job_technicians (job_id, user_id)
     SELECT $1, jt.user_id FROM job_technicians jt JOIN users u ON u.id = jt.user_id
      WHERE jt.job_id = $2 AND u.is_active ON CONFLICT DO NOTHING`,
    [toJobId, fromJobId]);
}

// Makes the next visit of a completed recurring job. Returns the new job's id,
// or null when there is nothing to do (not recurring, or already repeated).
async function repeatCompletedJob(jobId) {
  const client = await pool.connect();
  let made = null;
  try {
    await client.query('BEGIN');
    const { rows: [j] } = await client.query('SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [jobId]);
    if (!j || !j.is_recurring || !INTERVALS.includes(j.recurrence_interval) || j.repeated_job_id) {
      await client.query('ROLLBACK');
      return null;
    }
    const interval = j.recurrence_interval;

    // This visit: the last day it was booked in the diary, else today.
    const { rows: [last] } = await client.query(
      'SELECT MAX(scheduled_date) AS d FROM schedules WHERE job_id = $1', [jobId]);
    const visit = last?.d ? ymdOf(last.d) : todayNz();
    let next = addInterval(visit, interval);
    // Ticked off late: skip forward on the same cadence, never into the past.
    const today = todayNz();
    for (let i = 0; next <= today && i < 500; i++) next = addInterval(next, interval);

    const { rows: [n] } = await client.query(
      `INSERT INTO jobs (customer_id, site_id, type, description, priority, lead_tech_id, due_date,
                         is_recurring, recurrence_interval, recurrence_next_date, parent_job_id, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10,'new') RETURNING id`,
      [j.customer_id, j.site_id, j.type, j.description, j.priority, j.lead_tech_id, next,
       interval, addInterval(next, interval), j.id]);
    made = n.id;
    await copyTeam(client, j.id, made);
    await copyLines(client, j.id, made);
    await attachForms(client, made, j.type);

    let booked = 0;
    let operations = false;
    if (BOOKS_DIARY.has(interval)) {
      // Whoever did this visit, at the same times: the operations bookings on
      // its last day. An ordinary diary booking, so the office can drag it to
      // another day or give it to someone else.
      let { rows } = await client.query(
        `INSERT INTO schedules (job_id, user_id, scheduled_date, start_time, end_time, appointment_type)
         SELECT $1, s.user_id, $2, s.start_time, s.end_time, s.appointment_type
           FROM schedules s JOIN users u ON u.id = s.user_id
          WHERE s.job_id = $3 AND s.scheduled_date = $4 AND u.is_active
            AND s.appointment_type = 'operations'
          ORDER BY s.start_time NULLS LAST
         RETURNING user_id, appointment_type`,
        [made, next, j.id, visit]);
      // Nobody booked for operations on it: the job's operations person. The
      // lead tech, else an operations member of the team, else a field tech,
      // at the time this visit started (8am if it had none).
      if (!rows.length) {
        const { rows: [who] } = await client.query(
          `SELECT u.id FROM users u
            WHERE u.is_active AND (u.id = $2
               OR u.id IN (SELECT user_id FROM job_technicians WHERE job_id = $1))
              AND (u.id = $2 OR u.role IN ('operations', 'field_tech'))
            ORDER BY (u.id = $2) DESC NULLS LAST, (u.role = 'operations') DESC, u.name
            LIMIT 1`,
          [j.id, j.lead_tech_id]);
        if (who) {
          const { rows: [t] } = await client.query(
            `SELECT MIN(start_time) AS st, MIN(end_time) AS et FROM schedules
              WHERE job_id = $1 AND scheduled_date = $2`, [j.id, visit]);
          ({ rows } = await client.query(
            `INSERT INTO schedules (job_id, user_id, scheduled_date, start_time, end_time, appointment_type)
             VALUES ($1, $2, $3, $4, $5, 'operations') RETURNING user_id, appointment_type`,
            [made, who.id, next, t?.st || '08:00', t?.st ? t.et : null]));
        }
      }
      booked = rows.length;
      operations = rows.some(r => r.appointment_type === 'operations');
      for (const r of rows) {
        await client.query(
          'INSERT INTO job_technicians (job_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [made, r.user_id]);
      }
      if (booked && !operations) {
        await client.query(`UPDATE jobs SET status = 'scheduled' WHERE id = $1 AND status = 'new'`, [made]);
      }
    }

    await client.query('UPDATE jobs SET repeated_job_id = $2, updated_at = NOW() WHERE id = $1', [j.id, made]);
    await client.query('COMMIT');
    console.log(`[repeat] job ${j.id} completed: next visit ${made} on ${next}${booked ? `, ${booked} booking${booked === 1 ? '' : 's'}` : ''}`);
    // Booked in the diary is "scheduled for the install", same as booking by hand.
    // Where no status reads that way, it is at least off New, as a booking
    // with no type does.
    if (operations) {
      const moved = await advanceJobStatusByLabel(made, l => l.includes('scheduled') && l.includes('install')).catch(() => false);
      if (!moved) await pool.query(`UPDATE jobs SET status = 'scheduled' WHERE id = $1 AND status = 'new'`, [made]);
    }
    return made;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[repeat] could not make the next visit for job', jobId, err.message);
    return null;
  } finally {
    client.release();
  }
}

// A straight copy of a job: same customer, site, type, description, team and
// line items, as a new job with nothing booked, nothing invoiced and no
// repeat set (tick Recurring on the copy if it should repeat).
async function copyJob(jobId, { userId } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [j] } = await client.query('SELECT * FROM jobs WHERE id = $1', [jobId]);
    if (!j) { await client.query('ROLLBACK'); return null; }
    const { rows: [n] } = await client.query(
      `INSERT INTO jobs (customer_id, site_id, type, description, priority, lead_tech_id, status)
       VALUES ($1,$2,$3,$4,$5,$6,'new') RETURNING *`,
      [j.customer_id, j.site_id, j.type, j.description, j.priority || 'medium', j.lead_tech_id]);
    await copyTeam(client, j.id, n.id);
    if (userId && !(await client.query('SELECT 1 FROM job_technicians WHERE job_id=$1', [n.id])).rowCount) {
      // Nobody on the original: the person copying it goes on, so it shows in their list.
      await client.query('INSERT INTO job_technicians (job_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [n.id, userId]);
    }
    await copyLines(client, j.id, n.id);
    await attachForms(client, n.id, j.type);
    await client.query('COMMIT');
    return n;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { repeatCompletedJob, copyJob, addInterval, INTERVALS, DAYS, MONTHS, BOOKS_DIARY };
