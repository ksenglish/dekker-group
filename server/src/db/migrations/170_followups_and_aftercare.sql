-- Migration 170: follow-ups and aftercare (Kyle, 28/12/2026).
--
-- Five things that happen after the work is sold or done:
--   1. the salesperson hears when a customer opens their quote, and the office
--      gets a nudge drafted for quotes not accepted after 3 and 7 days;
--   2. (the drawing tool's symbols and backdrop live in the drawing's own JSON);
--   3. polite reminders on unpaid invoices at set days after they fall due;
--   4. a review request and referral offer once a job is complete and paid,
--      and its after photos offered for the website gallery;
--   5. a 12-month service reminder for every heat pump install.
-- Every email to a customer is switched off until an admin turns it on
-- (settings key 'automations', services/automations.js).

-- 1. Quote follow-up
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS view_notified_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS quote_followups (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id    UUID NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  stage       SMALLINT NOT NULL,            -- days after it was sent
  to_email    TEXT,
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  written_by  VARCHAR(20) NOT NULL DEFAULT 'template',   -- claudia | template
  status      VARCHAR(12) NOT NULL DEFAULT 'draft'
              CHECK (status IN ('draft', 'sent', 'dismissed')),
  todo_id     UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at     TIMESTAMPTZ,
  sent_by     UUID,
  UNIQUE (quote_id, stage)
);
CREATE INDEX IF NOT EXISTS quote_followups_status_idx ON quote_followups (status, created_at DESC);

-- 3. Overdue invoices
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS chase_paused BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS invoice_chases (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id  UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  stage       SMALLINT NOT NULL,            -- days overdue
  to_email    TEXT,
  status      VARCHAR(12) NOT NULL DEFAULT 'sending',  -- sending | sent | failed
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (invoice_id, stage)
);

-- 4. Reviews, referrals and the gallery
CREATE TABLE IF NOT EXISTS job_aftercare (
  job_id            UUID PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  completed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at           TIMESTAMPTZ,
  review_sent_at    TIMESTAMPTZ,
  review_status     VARCHAR(20),            -- sent | failed | no_email | opted_out
  gallery_added_at  TIMESTAMPTZ
);

ALTER TABLE customers ADD COLUMN IF NOT EXISTS referral_code VARCHAR(16);
CREATE UNIQUE INDEX IF NOT EXISTS customers_referral_code_idx ON customers (referral_code)
  WHERE referral_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS website_gallery (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id         UUID REFERENCES jobs(id) ON DELETE CASCADE,
  attachment_id  UUID REFERENCES job_attachments(id) ON DELETE CASCADE,
  media_id       UUID REFERENCES website_media(id) ON DELETE SET NULL,
  status         VARCHAR(12) NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'published', 'hidden')),
  caption        TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at     TIMESTAMPTZ,
  decided_by     UUID,
  UNIQUE (attachment_id)
);
CREATE INDEX IF NOT EXISTS website_gallery_status_idx ON website_gallery (status, created_at DESC);

-- 5. Heat pump service plans
CREATE TABLE IF NOT EXISTS service_plans (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id       UUID NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
  customer_id  UUID REFERENCES customers(id) ON DELETE SET NULL,
  due_date     DATE NOT NULL,
  token        UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  status       VARCHAR(12) NOT NULL DEFAULT 'scheduled'
               CHECK (status IN ('scheduled', 'emailed', 'picked', 'booked', 'cancelled')),
  emailed_at   TIMESTAMPTZ,
  picked_date  DATE,
  picked_at    TIMESTAMPTZ,
  note         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS service_plans_due_idx ON service_plans (status, due_date);
