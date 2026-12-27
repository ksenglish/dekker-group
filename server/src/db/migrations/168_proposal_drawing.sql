-- A technical drawing drawn for a proposal (Kyle, 28/12/2026): the Fence
-- calculator draws the fence from what was picked, and the drawing goes on the
-- quote as that line's technical drawing, ahead of any brochure. A PNG data
-- URL; most proposals have none.
ALTER TABLE job_proposals ADD COLUMN IF NOT EXISTS drawing_base64 TEXT;
