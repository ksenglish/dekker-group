-- Migration 174: the app asks Xero about open invoices (Kyle, 2/1/2027).
-- A payment reconciled in Xero marks the app's invoice paid. Xero's webhook
-- already does this the moment it fires; this is the back-up for when it
-- doesn't (not set up, or a delivery lost): when each invoice was last asked.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS xero_checked_at TIMESTAMPTZ;
