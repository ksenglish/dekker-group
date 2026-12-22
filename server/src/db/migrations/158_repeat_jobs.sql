-- Migration 158: repeat jobs (lawn mowing and the like)
--
-- A recurring job could only repeat monthly or longer, and the next one came
-- out as a bare job with no lines and nothing in the diary. Now it can repeat
-- weekly, fortnightly or every four weeks too, and the next one carries the
-- line items and, for the shorter repeats, its diary booking
-- (services/repeatJobs.js).
--
-- repeated_job_id records the next job once it has been made, so a job is
-- only ever repeated once: moving it off Complete and back, or saving it
-- again, makes no second copy. It is also how the job page links forward.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS repeated_job_id UUID REFERENCES jobs(id) ON DELETE SET NULL;

-- Jobs repeated before this change already have their next job; mark them
-- so finishing them again doesn't make another.
UPDATE jobs p SET repeated_job_id = c.id
  FROM (SELECT DISTINCT ON (parent_job_id) id, parent_job_id FROM jobs
         WHERE parent_job_id IS NOT NULL ORDER BY parent_job_id, created_at) c
 WHERE c.parent_job_id = p.id AND p.repeated_job_id IS NULL AND p.is_recurring;
