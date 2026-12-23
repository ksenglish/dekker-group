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

-- Who approved it for Xero, and when. Nothing goes to Xero before someone in
-- the office approves it; approving sends it (Kyle, 23/12/2026).
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS xero_bill_approved_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS xero_bill_approved_at TIMESTAMPTZ;

-- The due date printed on a supplier bill, as the scan read it. The Xero bill
-- is due then; with none (Bunnings and the like), the 20th of the next month.
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS due_date DATE;
