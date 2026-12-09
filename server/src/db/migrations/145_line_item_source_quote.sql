-- A job can have more than one accepted quote, and it has to add them up.
--
-- One job, one scope of work, was the assumption: accepting a quote replaced
-- the job's line items with that quote's, because the quote the customer
-- signed is the agreed work and the job should reflect it.
--
-- That holds for one quote. The business quotes a job one proposal at a time —
-- the concrete pad, the deck, the retaining wall, the boxing — and the customer
-- accepts them as they decide. On JB01633 the customer accepted QT-0426 for
-- $2,610.67 and later QT-0515 for $750.00, and the job read $750.00: accepting
-- the second quote deleted the first one's work off the job. Not a display
-- fault. The lines were gone, so the invoice raised from that job, the margin
-- on it and the revenue in the forecast were all short by the earlier quote.
--
-- Materials already solved this. job_materials carries source_quote_id, and a
-- sync removes only the rows that quote put there, leaving every other quote's
-- and anything added by hand alone. Line items never got the column, so they
-- had no way to remove one quote's work without removing all of it.
ALTER TABLE line_items ADD COLUMN IF NOT EXISTS source_quote_id UUID
  REFERENCES quotes(id) ON DELETE SET NULL;

COMMENT ON COLUMN line_items.source_quote_id IS
  'For a job''s own line (quote_id IS NULL): the accepted quote this line came '
  'from, so re-accepting or re-syncing that quote replaces its lines and leaves '
  'every other quote''s alone. NULL means somebody put the line on the job '
  'themselves — by hand, or from a cost or time entry — and no quote sync '
  'touches it. See migration 145.';

CREATE INDEX IF NOT EXISTS idx_line_items_source_quote
  ON line_items(source_quote_id) WHERE source_quote_id IS NOT NULL;

-- ── Saying where the lines already on a job came from ──────────────────────
--
-- Whatever is on a job now was put there by the most recently accepted quote
-- on it, because that is exactly what the old sync did: delete everything,
-- insert that quote's. So that quote is stamped on them.
--
-- Stamped without checking the lines still match it. A line edited since, or
-- added from a docket since, is claimed by that quote here — and the only
-- thing that reads the stamp is a sync of that same quote, which already
-- deleted those lines before today. Matching on content instead would leave
-- an edited line unstamped, and the restore below would then add the quote's
-- original alongside it. A duplicated line is money counted twice; a
-- mis-stamped one is a line that behaves exactly as it did yesterday.
WITH latest AS (
  SELECT DISTINCT ON (job_id) id, job_id
    FROM quotes
   WHERE status = 'accepted' AND job_id IS NOT NULL
   ORDER BY job_id, accepted_at DESC NULLS LAST, updated_at DESC
)
UPDATE line_items li
   SET source_quote_id = latest.id
  FROM latest
 WHERE li.job_id = latest.job_id
   AND li.quote_id IS NULL
   AND li.source_quote_id IS NULL;

-- ── Putting back what the old sync deleted ─────────────────────────────────
--
-- Every accepted quote with nothing of its own on its job lost its lines to a
-- later acceptance. The quote kept its own copy of them — that is what
-- quote_id is for — so they can be put back exactly as they were signed.
--
-- Only ever adds. A line nobody wanted can be deleted off the job in a second;
-- a line silently missing is what sent an invoice out short.
INSERT INTO line_items
  (job_id, quote_id, source_quote_id, description, quantity, unit_price,
   product_id, product_name, unit_cost_cents, unit_cost_overridden)
SELECT qt.job_id, NULL, qt.id, q.description, q.quantity, q.unit_price,
       q.product_id, q.product_name, q.unit_cost_cents, q.unit_cost_overridden
  FROM line_items q
  JOIN quotes qt ON qt.id = q.quote_id
 WHERE qt.status = 'accepted'
   AND qt.job_id IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM line_items j
      WHERE j.job_id = qt.job_id
        AND j.quote_id IS NULL
        AND j.source_quote_id = qt.id
   )
 ORDER BY q.created_at;
