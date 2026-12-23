-- An online copy of an invoice for the customer, like a quote's (/i/<token>).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS public_token UUID DEFAULT gen_random_uuid();
UPDATE invoices SET public_token = gen_random_uuid() WHERE public_token IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_public_token ON invoices(public_token);
-- When the customer first opened it.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS viewed_at TIMESTAMPTZ;

-- 'cancelled' was offered on the invoice page and counted in the lists, but
-- the original check (001) never allowed it, so saving it failed. A void in
-- Xero now sets it too.
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_status_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_status_check
  CHECK (status IN ('draft', 'sent', 'paid', 'overdue', 'cancelled'));
