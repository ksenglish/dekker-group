-- Quotes and invoices Claudia drafted, and the request that asked for them
-- (Kyle, 23/12/2026). A quote she drafted is approved by an admin before it
-- can be emailed; invoices are admin-only already.
ALTER TABLE quotes   ADD COLUMN IF NOT EXISTS claudia_request_id UUID REFERENCES claudia_requests(id) ON DELETE SET NULL;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS claudia_request_id UUID REFERENCES claudia_requests(id) ON DELETE SET NULL;

-- A third tier for the hard ones (Kyle, 23/12/2026): Haiku, then Sonnet, then
-- Opus only when Sonnet hands a request up.
ALTER TABLE claudia_requests DROP CONSTRAINT IF EXISTS claudia_requests_tier_check;
ALTER TABLE claudia_requests ADD CONSTRAINT claudia_requests_tier_check CHECK (tier IN ('simple', 'standard', 'complex'));
