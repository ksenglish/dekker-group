-- Quotes and invoices Claudia drafted, and the request that asked for them
-- (Kyle, 23/12/2026). A quote she drafted is approved by an admin before it
-- can be emailed; invoices are admin-only already.
ALTER TABLE quotes   ADD COLUMN IF NOT EXISTS claudia_request_id UUID REFERENCES claudia_requests(id) ON DELETE SET NULL;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS claudia_request_id UUID REFERENCES claudia_requests(id) ON DELETE SET NULL;
