-- Documents that were scanned before fuel receipts were read as fuel.
--
-- There are months of them: every Gull receipt that arrived went to the model,
-- was found to have no job number on it, and was dropped into PDF Check. They
-- are all still here, and the PDF still says who bought the fuel and how much
-- of it — so they can be read now and counted with the rest.
--
-- This marks the ones that have been looked at, so a second look only has to
-- open what has arrived since. A null means never looked at, which is what
-- every document in the table is today.
ALTER TABLE job_cost_scans ADD COLUMN IF NOT EXISTS fuel_checked_at TIMESTAMPTZ;

-- The working set: what has not been looked at yet. Small and getting
-- smaller, which is the point of the index.
CREATE INDEX IF NOT EXISTS job_cost_scans_fuel_unchecked
  ON job_cost_scans (created_at)
  WHERE fuel_checked_at IS NULL;
