-- Deposit and final invoices, and the customer picking their installation
-- date (Kyle, 23/12/2026). Off unless switched on: a default in Settings ›
-- Integrations › Deposits and booking (off), and a switch on each job that
-- overrides it. When on for a job:
--   1. the quote being accepted makes a DRAFT deposit invoice, from the
--      quote's lines at the job type's deposit percentage, for an admin to
--      check and send;
--   2. sending it emails the customer a link to pick their installation date,
--      from the days the crew who do that kind of job are free;
--   3. the job being marked complete makes a DRAFT final invoice from the
--      job's lines, less the deposit where it has been paid.
-- See services/quoteAcceptance.js.

-- The kinds of job each person installs: job type names (Dekker Air,
-- fencing...). The crew for a job is everyone tagged with its type.
ALTER TABLE users ADD COLUMN IF NOT EXISTS trades TEXT[] NOT NULL DEFAULT '{}';

-- On or off for this job; NULL follows the default in Settings.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS billing_automation BOOLEAN;
-- How many of the crew to book on this job; NULL: the default (2). Kyle,
-- 24/12/2026: 2 at 8 hours a day by default, up to 3 or 4 on some jobs.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS crew_size SMALLINT;
-- The same, chosen in the quote calculator while the job is priced (1 for a
-- small deck). The job's own setting wins over it; NULL: the default.
ALTER TABLE job_proposals ADD COLUMN IF NOT EXISTS crew_size SMALLINT;
-- The final invoice drafted when the job was completed, so it's made once.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS auto_final_invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL;

-- A deposit invoice bills a share of the quote, not the job's lines.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS is_deposit BOOLEAN NOT NULL DEFAULT false;
-- On a final invoice: the deposit it takes off, and how much (before GST) —
-- only what the customer has paid of it.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deposit_invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deposit_credit INTEGER NOT NULL DEFAULT 0;
-- What the admin should check before approving it (the deposit shows unpaid).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS review_note TEXT;
-- The deposit showed unpaid, so this invoice bills the job in full: when it's
-- approved, the unpaid deposit is voided in Xero. Never before.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS void_deposit_on_approval BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS deposit_invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booking_token UUID;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booking_sent_at TIMESTAMPTZ;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booked_at TIMESTAMPTZ;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booked_date DATE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_quotes_booking_token ON quotes(booking_token);

-- The deposit percentages Kyle gave (23/12/2026), on the job types that have
-- none yet: Dekker Air 20%; building, landscaping, renovations and property
-- maintenance 50%. Editable in Settings › Job Types. Any other type is left
-- without one, so no deposit is drafted for it until one is set.
UPDATE settings s SET value = (
  SELECT jsonb_agg(
           CASE
             WHEN jsonb_typeof(e) <> 'object' OR e ? 'deposit_percent' THEN e
             WHEN e->>'name' ~* '\mair\M' THEN e || '{"deposit_percent": 20}'
             WHEN e->>'name' ~* '(build|landscap|renovat|property maintenance)' THEN e || '{"deposit_percent": 50}'
             ELSE e
           END ORDER BY ord)
    FROM jsonb_array_elements(s.value) WITH ORDINALITY AS t(e, ord))
 WHERE s.key = 'job_types' AND jsonb_typeof(s.value) = 'array' AND jsonb_array_length(s.value) > 0;
