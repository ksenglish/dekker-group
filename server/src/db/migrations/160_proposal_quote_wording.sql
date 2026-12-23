-- How a calculator wants its scope worded on the quote (Kyle, 23/12/2026):
-- the main product's description, then Inclusions and Exclusions as bullet
-- lists, in place of a bullet for every material. {main, inclusions[],
-- exclusions[]}; null keeps the bullet-per-product wording.
ALTER TABLE job_proposals ADD COLUMN IF NOT EXISTS quote_wording JSONB;
