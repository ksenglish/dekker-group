-- Fuel, bought by a person rather than for a job.
--
-- A Gull Teams receipt is not a supplier invoice in the sense the rest of this
-- app means: there is no job number on it, nothing on it reaches the price
-- list, and the thing worth knowing is not what was bought but who bought it.
-- Every fill emails the office a receipt naming the team member, the litres,
-- the pump price and the site, and until now that was twenty PDFs a week with
-- nowhere to go — each one read by the model, found to have no job number, and
-- dropped into PDF Check for somebody to file by hand.
--
-- So the receipt is read for what it actually says. The PDF still goes where
-- every other document goes, a row in job_cost_scans filed into a folder, so
-- it is findable, openable and countable in Operating Costs exactly as before.
-- What this table adds is the part a folder cannot answer: how much fuel, by
-- whom, on what day.

CREATE TABLE IF NOT EXISTS fuel_purchases (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- The document it was read off. CASCADE: deleting the receipt deletes the
  -- figures read off it, because a fuel purchase with no receipt behind it is
  -- a number nobody can check.
  scan_id     UUID REFERENCES job_cost_scans(id) ON DELETE CASCADE,

  -- Who filled up. The name is what the receipt printed and is never lost;
  -- user_id is that name matched to somebody on the Users page, which can
  -- fail — a new starter, a nickname, a member who is not an app user at all.
  -- A report groups by the user where there is one and by the name where
  -- there is not, so an unmatched member still counts.
  user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  member_name TEXT NOT NULL,
  member_key  TEXT NOT NULL,
  mobile      TEXT,

  -- When the fuel was bought, off the receipt — not when the email arrived.
  -- A Friday night fill emailed on Monday belongs to the Friday, and every
  -- figure in the report is grouped by this.
  purchased_at TIMESTAMPTZ NOT NULL,

  site        TEXT,
  grade       TEXT,
  litres      NUMERIC(10, 3),

  -- Money in cents, the way the rest of the app holds it. Inclusive of GST
  -- because that is what a pump charges and what the receipt prints; the
  -- ex-GST figure is the one carried on the scan's line item, and the two are
  -- kept apart rather than one being derived in four places.
  fuel_cents           INTEGER,
  total_cents          INTEGER,
  gst_cents            INTEGER,

  -- The pump price as printed, in tenths of a cent: $3.086/L is 3086. A pump
  -- really does charge in tenths and rounding it to the cent would make the
  -- litres and the money stop agreeing. The average price in a report is
  -- worked out from the money and the litres, not from this — this is what the
  -- board at the station said.
  price_per_litre_tenths INTEGER,

  card_last4  VARCHAR(4),
  reference   TEXT,
  supplier    TEXT,

  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The same transaction arriving twice. The scanner already recognises a
-- byte-identical PDF from its fingerprint; this catches the one that was
-- re-rendered or forwarded, where the bytes differ and the transaction does
-- not. Reference and minute together: a five-character reference on its own
-- is short enough to collide eventually.
CREATE UNIQUE INDEX IF NOT EXISTS fuel_purchases_transaction
  ON fuel_purchases (LOWER(reference), purchased_at)
  WHERE reference IS NOT NULL;

CREATE INDEX IF NOT EXISTS fuel_purchases_when ON fuel_purchases (purchased_at DESC);
CREATE INDEX IF NOT EXISTS fuel_purchases_user ON fuel_purchases (user_id, purchased_at DESC);
CREATE INDEX IF NOT EXISTS fuel_purchases_member ON fuel_purchases (member_key, purchased_at DESC);
CREATE INDEX IF NOT EXISTS fuel_purchases_scan ON fuel_purchases (scan_id);

-- The members Gull knows about, and who each one is here.
--
-- Kept as a table of its own rather than matched afresh on every receipt, for
-- two reasons: a member whose name does not match anybody can be pointed at
-- the right person once instead of every time, and that decision then applies
-- backwards to the fills already recorded as well as forwards. The folder the
-- receipts are filed into is named from display_name, so renaming a member
-- here renames nothing already filed — the folder stays where the PDFs are.
CREATE TABLE IF NOT EXISTS fuel_members (
  member_key   TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  user_id      UUID REFERENCES users(id) ON DELETE SET NULL,
  folder_id    UUID REFERENCES cost_folders(id) ON DELETE SET NULL,
  linked_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  first_seen   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE fuel_purchases IS
  'One fill, read off a fuel receipt: who, when, how many litres, what it cost. '
  'The receipt itself is the job_cost_scans row it points at. See migration 140.';

COMMENT ON COLUMN fuel_purchases.member_key IS
  'The member name folded for matching (lower case, punctuation and spacing '
  'removed), so "Jesse Cadle", "jesse cadle" and "Jesse  Cadle" are one person.';

COMMENT ON TABLE fuel_members IS
  'Each fuel-card member Gull has billed us for, and which app user they are. '
  'A member with no user_id still counts in the report, under their own name.';
