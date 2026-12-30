-- More than one technical drawing on a quote line (Kyle, 30/12/2026): the
-- Deck calculator's decking, joists, and bearers and piles views, each its own
-- drawing after the first (drawing_base64). [{ title, png }], PNG data URLs.
ALTER TABLE job_proposals ADD COLUMN IF NOT EXISTS more_drawings JSONB;
