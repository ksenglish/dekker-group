// The week's hours for payroll, and the file Smartly Payroll imports.
//
// Smartly takes a CSV from a "third party timesheet provider" under
// Pay run › Timesheet import. Each line starts with its type:
//   #50  normal pay:  employee code, pay rate number (1, 2 or 3), hours,
//                     and Days Paid on the employee's last #50 line
//   #51  allowances, #60 leave: not written by this export yet
//
// NOT YET CHECKED against Smartly's own help page ("timesheet import from a
// third party provider"); the layout here is as Kyle described it. Do a test
// import before the first real pay run: Smartly shows the rows it could not
// read before anything is processed, and the file can be fixed and
// re-imported. If a column is off, it is all in smartlyLines() below.
const pool = require('../db/pool');

const round2 = n => Math.round(n * 100) / 100;

// Every active person with hours in the period, plus anyone with a Smartly
// code (so an employee with no hours that week is seen, not silently missed).
async function weekHours(from, to) {
  const { rows } = await pool.query(
    `SELECT u.id AS user_id, u.name, u.role, u.smartly_employee_code,
            t.date::text AS date, SUM(t.hours)::float AS hours
       FROM users u
       LEFT JOIN timesheets t ON t.user_id = u.id AND t.date BETWEEN $1 AND $2
      WHERE u.is_active AND (t.id IS NOT NULL OR u.smartly_employee_code IS NOT NULL)
      GROUP BY u.id, u.name, u.role, u.smartly_employee_code, t.date
      ORDER BY u.name, t.date`,
    [from, to]);

  const people = new Map();
  for (const r of rows) {
    if (!people.has(r.user_id)) {
      people.set(r.user_id, {
        user_id: r.user_id, name: r.name, role: r.role,
        smartly_employee_code: r.smartly_employee_code || null,
        days: {}, total_hours: 0, days_worked: 0,
      });
    }
    const p = people.get(r.user_id);
    if (r.date && r.hours > 0) {
      p.days[r.date] = round2(r.hours);
      p.total_hours = round2(p.total_hours + r.hours);
      p.days_worked += 1;
    }
  }
  return [...people.values()];
}

// The CSV. One #50 line per person, all hours at pay rate 1 (ordinary time):
// the app does not know who is on overtime rates, so anything at rate 2 or 3
// is adjusted in Smartly after the import.
function smartlyLines(people) {
  const lines = [];
  for (const p of people) {
    if (!p.total_hours) continue;
    lines.push(['#50', p.smartly_employee_code, 1, p.total_hours.toFixed(2), p.days_worked].join(','));
  }
  // No header line, and no trailing commas: Smartly reads the line type from
  // the first column, and stray empty fields break its reading of the file.
  return lines.join('\r\n') + (lines.length ? '\r\n' : '');
}

module.exports = { weekHours, smartlyLines };
