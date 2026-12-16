-- What a line that isn't stock or a job was actually spent on.
--
-- Migration 121 gave every line on a supplier invoice a destination: a stock
-- location, a job, or "used up". That last one has become the drawer
-- everything else goes in — screws and sealant, a van service, a set of tyres,
-- printer paper — and once it is in there nobody can ask what the vans cost
-- this year, because the answer is mixed in with the sandpaper.
--
-- So a used-up line can now carry a spend category, two levels deep at most:
--
--   Consumables              screws, sealant, sandpaper
--   Expenses › Vehicle       servicing, tyres, registration
--   Expenses › Office        stationery, printer ink
--   Expenses › Staff         cafe coffees, team lunches
--
-- Admins can add more. A used-up line with no category is still allowed: it
-- is the "something else" answer, and old placements all start there.

CREATE TABLE IF NOT EXISTS spend_categories (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        VARCHAR(80) NOT NULL,
  parent_id   UUID REFERENCES spend_categories(id) ON DELETE RESTRICT,
  sort_order  INT NOT NULL DEFAULT 0,
  -- Hidden rather than deleted: lines already filed under it keep their name.
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One "Vehicle" under Expenses; a second would split the same spending in two.
CREATE UNIQUE INDEX IF NOT EXISTS spend_categories_name
  ON spend_categories (COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), LOWER(name));

INSERT INTO spend_categories (name, sort_order)
SELECT v.name, v.sort_order FROM (VALUES ('Consumables', 1), ('Expenses', 2)) v(name, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM spend_categories c WHERE c.parent_id IS NULL AND LOWER(c.name) = LOWER(v.name));

INSERT INTO spend_categories (name, parent_id, sort_order)
SELECT v.name, e.id, v.sort_order
  FROM (VALUES ('Vehicle', 1), ('Office', 2), ('Staff', 3)) v(name, sort_order)
  JOIN spend_categories e ON e.parent_id IS NULL AND LOWER(e.name) = 'expenses'
 WHERE NOT EXISTS (SELECT 1 FROM spend_categories c WHERE c.parent_id = e.id AND LOWER(c.name) = LOWER(v.name));

ALTER TABLE scan_line_placements
  ADD COLUMN IF NOT EXISTS spend_category_id UUID REFERENCES spend_categories(id) ON DELETE SET NULL;

-- What the line cost each, as read off the document when it was placed. The
-- spend report sums these; reading them back out of parsed_items every time
-- would work until somebody edited the lines.
ALTER TABLE scan_line_placements ADD COLUMN IF NOT EXISTS unit_price NUMERIC(12,2);

UPDATE scan_line_placements p
   SET unit_price = CASE
         WHEN (s.parsed_items -> p.line_index ->> 'unit_price') ~ '^-?[0-9]+(\.[0-9]+)?$'
         THEN (s.parsed_items -> p.line_index ->> 'unit_price')::numeric
         ELSE 0 END
  FROM job_cost_scans s
 WHERE s.id = p.scan_id AND p.unit_price IS NULL AND jsonb_typeof(s.parsed_items) = 'array';

DO $$
BEGIN
  -- A category is an answer to "used up on what", so it only goes on those.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'scan_line_placements_spend_category_check') THEN
    ALTER TABLE scan_line_placements ADD CONSTRAINT scan_line_placements_spend_category_check
      CHECK (spend_category_id IS NULL OR destination = 'not_stock');
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS scan_line_placements_spend_category
  ON scan_line_placements (spend_category_id) WHERE spend_category_id IS NOT NULL;

-- Where a supplier's lines usually go. ADR Shop is the vans, every time, so the
-- second ADR invoice should offer Expenses › Vehicle and need only a yes.
-- Learnt from what was last chosen; nothing is filed on its say-so alone.
CREATE TABLE IF NOT EXISTS supplier_spend_defaults (
  supplier_key       TEXT PRIMARY KEY,
  supplier           TEXT NOT NULL,
  spend_category_id  UUID NOT NULL REFERENCES spend_categories(id) ON DELETE CASCADE,
  times_used         INT NOT NULL DEFAULT 1,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE spend_categories IS
  'Categories for used-up invoice lines (Consumables, Expenses > Vehicle, ...). See migration 150.';
