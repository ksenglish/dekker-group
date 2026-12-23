-- The Xero sales account an invoice's revenue goes to (Sales - HVAC, Sales -
-- Landscaping, ...). Empty means the default set in Settings > Integrations.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS xero_account_code VARCHAR(20);
