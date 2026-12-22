-- Day-before reminder emails to customers for booked operations visits
-- (services/jobReminders.js).

-- A customer who doesn't want them.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS no_reminder_emails BOOLEAN NOT NULL DEFAULT false;

-- One reminder per job per visit day, claimed before it is sent so a restart
-- or a second server cannot send it twice.
CREATE TABLE IF NOT EXISTS job_reminders (
  job_id     UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  visit_date DATE NOT NULL,
  recipient  TEXT,
  start_time TIME,
  status     VARCHAR(20) NOT NULL DEFAULT 'sending',
  sent_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (job_id, visit_date)
);

-- Off until an admin turns it on in Settings.
INSERT INTO settings (key, value) VALUES ('job_reminder_emails', '{"enabled": false}')
ON CONFLICT (key) DO NOTHING;
