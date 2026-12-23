-- When a customer accepts a quote online (Kyle, 23/12/2026), each switched
-- on in Settings › Integrations › When a quote is accepted, both off to
-- start with:
--   1. a deposit invoice is made and emailed to them;
--   2. they're sent a link to pick their installation date, from the days
--      the crew who do that kind of job are free.
-- See services/quoteAcceptance.js.

-- The kinds of job each person installs: job type names (Dekker Air,
-- fencing...). The crew for a job is everyone tagged with its type.
ALTER TABLE users ADD COLUMN IF NOT EXISTS trades TEXT[] NOT NULL DEFAULT '{}';

-- A deposit invoice bills a share of the quote, not the job's lines. Later
-- invoices on the job take it off (services/invoiceDocument.js).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS is_deposit BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS deposit_invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booking_token UUID;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booking_sent_at TIMESTAMPTZ;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booked_at TIMESTAMPTZ;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS booked_date DATE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_quotes_booking_token ON quotes(booking_token);
