-- The drawing as measurements, not only as a picture of measurements.
--
-- An ArcSite drawing comes down as a PNG or a PDF, which is right for looking
-- at and for putting on a quote, and useless for pricing: a picture of a room
-- has no corners in it to read. ArcSite also offers the same drawing as DXF,
-- which is plain text with real coordinates in it, and the pull was already
-- being handed the URL of it and throwing it away.
--
-- So it is kept beside the picture rather than in a row of its own. One
-- drawing is one row — the upsert the pull does is keyed on
-- (job_id, arcsite_drawing_id), and a second row for the same drawing would
-- have nothing unique to key on and would come back as a duplicate tile on
-- the Pre-Install tab that nobody could tell from the first.
--
-- Same two-places-to-live as every other file here: the bucket when one is
-- configured, the row itself when it is not.
ALTER TABLE job_attachments ADD COLUMN IF NOT EXISTS dxf_storage_key TEXT;
ALTER TABLE job_attachments ADD COLUMN IF NOT EXISTS dxf_base64 TEXT;
ALTER TABLE job_attachments ADD COLUMN IF NOT EXISTS dxf_bytes BIGINT;

COMMENT ON COLUMN job_attachments.dxf_storage_key IS
  'Object key for the ArcSite DXF of this drawing, when a bucket is configured.';
COMMENT ON COLUMN job_attachments.dxf_base64 IS
  'The ArcSite DXF as a data URL, for installations with no bucket.';
