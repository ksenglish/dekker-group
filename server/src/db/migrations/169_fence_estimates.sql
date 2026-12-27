-- Fence estimates built by customers online, or emailed from the Sales
-- Presenter (Kyle, 28/12/2026): what was picked, what it came to, and the
-- drawing, kept with the lead a pre-inspection booking makes.
CREATE TABLE IF NOT EXISTS fence_estimates (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source         VARCHAR(20) NOT NULL DEFAULT 'online',   -- online | presenter
  kind           VARCHAR(20) NOT NULL DEFAULT 'email',    -- email | booking
  lead_id        UUID REFERENCES leads(id) ON DELETE SET NULL,
  job_id         UUID REFERENCES jobs(id) ON DELETE SET NULL,
  name           VARCHAR(255),
  email          VARCHAR(255),
  phone          VARCHAR(50),
  address        TEXT,
  title          VARCHAR(255),
  total_inc_gst  INTEGER,
  summary        JSONB NOT NULL DEFAULT '[]',
  picks          JSONB NOT NULL DEFAULT '{}',
  drawing_base64 TEXT,
  created_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS fence_estimates_lead ON fence_estimates (lead_id);
CREATE INDEX IF NOT EXISTS fence_estimates_created ON fence_estimates (created_at DESC);
