-- Migration 157: what each person is paid per hour, and their hourly cost
-- worked out from it
--
-- pay_rate is the straight wage: what somebody is paid per hour before tax,
-- without KiwiSaver, ACC, holiday pay or any other on-cost. It is what the
-- weekly pay summary multiplies the hours by.
--
-- cost_rate (095) stays what an hour of theirs costs the business on a job,
-- and job costs keep reading it. For anyone with a pay rate it is no longer
-- typed in: it is pay_rate plus the on-cost percentage, one company-wide
-- setting (settings key 'labour_on_cost_percent'), worked out by the server
-- whenever either changes. Without a pay rate (a contractor, say) the hourly
-- cost can still be typed in as before.
--
-- Admin only, like cost_rate.
ALTER TABLE users ADD COLUMN IF NOT EXISTS pay_rate NUMERIC(10,2);

COMMENT ON COLUMN users.pay_rate IS
  'Straight hourly wage in NZD before tax, excluding KiwiSaver, ACC and other on-costs. Admin only. cost_rate is worked out from it.';

-- 15% to start with, for Kyle to check with the accountant.
INSERT INTO settings (key, value, updated_at) VALUES ('labour_on_cost_percent', '15', NOW())
ON CONFLICT (key) DO NOTHING;

-- Until now the hourly cost has held the straight wage (Kyle, 21/12/2026), so
-- it becomes the pay rate and the cost is worked out from it. Subcontractors
-- are left as they were: theirs is a contract rate, not a wage.
UPDATE users
   SET pay_rate = cost_rate,
       cost_rate = ROUND(cost_rate * 1.15, 2)
 WHERE pay_rate IS NULL AND cost_rate IS NOT NULL AND role <> 'subcontractor';
