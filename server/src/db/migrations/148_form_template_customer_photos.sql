-- Which post-install forms the customer is allowed to see photos from.
--
-- The service report that gets shared with a customer now carries the crew's
-- post-install photos. Not every post-install form is meant for them: some are
-- an internal record. This is the switch, per form.
--
-- The column defaults to FALSE so that anything creating a form without an
-- opinion creates one the customer cannot see. Settings sets it explicitly for
-- every new post-install form, and the backfill below switches on the ones
-- that already exist — showing the customer the finished work is the point of
-- the change, and a form that should stay internal is switched off in
-- Settings → Forms. Pre-install forms are never drawn on the report either
-- way.
ALTER TABLE form_templates
  ADD COLUMN IF NOT EXISTS show_photos_on_report BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE form_templates SET show_photos_on_report = TRUE WHERE stage = 'post_install';
