-- Documents looked at before a nameless receipt could be read.
--
-- The backfill marks every document it opens, so that pressing it again only
-- asks about what has arrived since. That is right until the reading itself
-- gets better: a Gull app receipt opened yesterday was honestly found to be
-- unreadable, and would never be opened again.
--
-- So anything checked but not yet counted is put back in the queue. Opening a
-- PDF is free, the ones that are still not fuel will be marked again, and the
-- alternative is a month of somebody's fuel that no press of the button can
-- ever reach.
UPDATE job_cost_scans s
   SET fuel_checked_at = NULL
 WHERE s.fuel_checked_at IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM fuel_purchases p WHERE p.scan_id = s.id);
