-- Migration 172: automatic quote reminders (Kyle, 2/1/2027).
--
-- A plain reminder email with the quote's online link goes to the customer
-- at the follow-up days, by itself, until the quote is accepted. Only for
-- quotes that go out from now on: every quote already sent is marked out of
-- it; drafts not yet sent, and every new quote, are in it.
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS auto_reminders BOOLEAN NOT NULL DEFAULT TRUE;
UPDATE quotes SET auto_reminders = FALSE WHERE sent_at IS NOT NULL;
