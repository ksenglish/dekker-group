-- Which of a job's post-install photos the customer is shown.
--
-- The crew drop everything on the Post Install Forms tab: before shots, a
-- muddy path, a close-up of a fault, and the finished work. Only some of that
-- is a thing to put in front of the customer, so each photo is picked rather
-- than the whole tab going out.
--
-- Defaults to FALSE: a photo reaches the customer only when somebody ticks it.
ALTER TABLE job_attachments
  ADD COLUMN IF NOT EXISTS show_on_report BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_job_attachments_on_report
  ON job_attachments(job_id) WHERE show_on_report;

-- The first attempt at this hung the photos off the form templates, which was
-- the wrong place: the photos the customer should see are the ones on the job,
-- not answers inside a form. Nothing read this column.
ALTER TABLE form_templates DROP COLUMN IF EXISTS show_photos_on_report;
