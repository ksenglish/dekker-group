-- When the Price List is wrong about this line.
--
-- Migration 136 let an admin type a cost against a line that had nothing on the
-- Price List to read. The Price List still won wherever it had an answer, and
-- that is usually right: it is the figure that keeps itself up to date, so the
-- margin on screen is today's margin rather than August's.
--
-- But it is not always right. A supplier quotes this job a price that is not
-- the list price. A product is on the list at trade and this one came off the
-- shelf. A line's product is close enough to pick but not what was actually
-- bought. In all of those the list is honestly reporting a cost that is not the
-- cost of THIS line, and until now there was no way to say so — the typed
-- figure was ignored because the list had spoken.
--
-- So: an admin can now change any cost on the column, and this records that
-- they did. Where it is false the line reads the Price List live, exactly as
-- before. Where it is true the typed figure wins and stays put, because
-- somebody looked at this line and said what it costs.
--
-- It is deliberately NOT inferred from unit_cost_cents being present. A quote
-- raised from a proposal arrives with a cost already stored against every line
-- (see proposalController) — a snapshot of what the proposal was worked out
-- from. Treating that as an override would have quietly frozen every
-- proposal-built line to its proposal-day cost, which is the opposite of what
-- the live read is for. Only an admin typing in the box sets this.
ALTER TABLE line_items ADD COLUMN IF NOT EXISTS unit_cost_overridden BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN line_items.unit_cost_overridden IS
  'True when an admin typed unit_cost_cents against this line deliberately, in '
  'which case it wins over the product''s Price List cost. False means read the '
  'Price List live where there is one. See migration 143.';
