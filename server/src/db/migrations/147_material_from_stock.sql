-- A material we already hold is not something to order.
--
-- The list groups by supplier, because the list exists to be ordered from.
-- But a product sitting in the warehouse or on a van has no supplier question
-- left in it: it needs collecting, not buying. Landing it under Bunnings with
-- "To order" beside it is how eight get ordered with seven on the shelf.
--
-- So a line now says where it is coming from. NULL is the ordinary case and
-- means a supplier; 'warehouse' or 'van' means our own shelf, and the line is
-- grouped and acted on accordingly.
--
-- The location is kept as well as the kind, because "Van Stock · 1 each" is
-- not an instruction until somebody knows whose van. ON DELETE SET NULL: a van
-- that is retired must not take the job's materials list with it, and the kind
-- on the row is enough to keep the line where it belongs.
ALTER TABLE job_materials ADD COLUMN IF NOT EXISTS stock_source VARCHAR(20);
ALTER TABLE job_materials ADD COLUMN IF NOT EXISTS stock_location_id UUID
  REFERENCES stock_locations(id) ON DELETE SET NULL;

DO $$
BEGIN
  ALTER TABLE job_materials ADD CONSTRAINT job_materials_stock_source_check
    CHECK (stock_source IS NULL OR stock_source IN ('warehouse', 'van'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Asked per job and product when a new line is split, to find what this job
-- has already claimed off the shelf — so a hand-added line cannot be given
-- the same seven latches the quote's line was given an hour ago.
CREATE INDEX IF NOT EXISTS job_materials_stock_idx
  ON job_materials (job_id, product_id) WHERE stock_source IS NOT NULL;

COMMENT ON COLUMN job_materials.stock_source IS
  'warehouse or van when this line comes off our own shelf; NULL when it is to be ordered from the supplier.';
COMMENT ON COLUMN job_materials.stock_location_id IS
  'Which warehouse or van the line is to be collected from.';
