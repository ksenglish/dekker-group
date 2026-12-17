// The week's hours for payroll, and the file Smartly Payroll imports.
//
// Smartly takes a CSV from a "third party timesheet provider" under
// Pay run › Timesheet import: comma-delimited, no header, each line starting
// with its type. This writes only #50, pay rate and hours:
//
//   #50,EmployeeID,PayRateID,Hours,DeptQuickRef,DaysPaid
//
//   EmployeeID    the employee's Smartly code (letters and digits, up to 5)
//   PayRateID     1, 2 or 3
//   Hours         decimal hours
//   DeptQuickRef  optional; left empty, so the employee's own costing applies
//   DaysPaid      only needed for employees without standard days, but
//                 harmless for the rest; Smartly adds it up across #50 lines
//
// From the SmartPayroll import file specification and Smartly's help centre,
// as read for this change (#51 allowances and #6x leave are not written).
// Smartly lists any row it cannot read before anything is processed, so the
// first import is worth checking; the layout is all in smartlyLines() below.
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
    lines.push(['#50', p.smartly_employee_code, 1, p.total_hours.toFixed(2), '', p.days_worked].join(','));
  }
  // No header line and nothing after Days Paid: Smartly reads the line type
  // from the first column, and stray trailing fields break its reading.
  return lines.join('\r\n') + (lines.length ? '\r\n' : '');
}

module.exports = { weekHours, smartlyLines };
