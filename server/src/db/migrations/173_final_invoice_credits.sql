-- Migration 173: the draft final invoice takes off invoices already raised
-- (Kyle, 2/1/2027). Before, a job that already had an invoice (a progress
-- claim, say) got no final invoice at all. Now each one sent before the job
-- was completed comes off the final, a line each, as [{ id, number, amount }]
-- (cents before GST), beside the paid deposit (deposit_credit).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS prior_credits JSONB;
