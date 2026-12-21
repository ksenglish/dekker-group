-- Migration 157: what each person is paid per hour, for the weekly pay summary
--
-- Not the same as cost_rate (095), which is what an hour of theirs costs the
-- business on a job and may carry more than their wage. This is the plain
-- hourly pay rate Fe checks the week's pay against. Admin only: it is read
-- and written only by the admin-only pay summary routes.
ALTER TABLE users ADD COLUMN IF NOT EXISTS pay_rate NUMERIC(10,2);

COMMENT ON COLUMN users.pay_rate IS
  'Ordinary hourly pay rate in NZD, before tax. Admin only: the pay summary report (routes/payroll.js).';
