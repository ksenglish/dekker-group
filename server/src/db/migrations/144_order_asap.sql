-- "Whenever you can" is an answer, and the form had no way to give it.
--
-- An order sent in to our own yard does not need a day. The pallet sits in the
-- depot until somebody takes it to the job, so naming a date asks the supplier
-- to hit a deadline that is not real — and a date that is not real is one
-- everybody learns to ignore, including the dates that matter.
--
-- NULL already meant "no date was given", which prints nothing at all. This is
-- the different thing: we have been asked and the answer is as soon as you
-- can. So it is said out loud on the order rather than left to a blank line.
--
-- A date and this are mutually exclusive, and the check says so rather than
-- leaving a row that claims both.
ALTER TABLE material_orders ADD COLUMN IF NOT EXISTS required_asap BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE material_orders DROP CONSTRAINT IF EXISTS material_orders_asap_has_no_date;
ALTER TABLE material_orders ADD CONSTRAINT material_orders_asap_has_no_date
  CHECK (NOT required_asap OR required_date IS NULL);

COMMENT ON COLUMN material_orders.required_asap IS
  'True when the order was sent asking for it as soon as possible rather than '
  'on a date. Only offered on depot orders, where there is no crew standing '
  'waiting. required_date is NULL when this is true. See migration 144.';
