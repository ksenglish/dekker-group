-- Each staff member's employee code in Smartly Payroll.
--
-- The Smartly timesheet import names people by this code, not by name, so
-- the "Export to Smartly" file can only carry someone who has one. Contractors
-- are paid outside Smartly and are left without one, which is also what
-- leaves them unticked in the export by default.
ALTER TABLE users ADD COLUMN IF NOT EXISTS smartly_employee_code VARCHAR(40);
