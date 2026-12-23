-- Scanned supplier bills sent to Xero as bills (services/xeroBills.js).
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS xero_bill_id UUID;
-- 'bill' (ACCPAY) or 'credit_note' (ACCPAYCREDIT).
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS xero_bill_kind VARCHAR(20);
-- Xero's status when last sent or linked (DRAFT, AUTHORISED, ...).
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS xero_bill_status VARCHAR(20);
-- True when it was already in Xero (entered by hand) and was linked, not sent.
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS xero_bill_linked BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS xero_bill_attached BOOLEAN;
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS xero_bill_sent_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS job_cost_scans_xero_bill ON job_cost_scans (xero_bill_id) WHERE xero_bill_id IS NOT NULL;

ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS xero_contact_id UUID;
