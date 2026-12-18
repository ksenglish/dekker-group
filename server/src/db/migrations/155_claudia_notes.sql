-- Claudia's notes: one short page of lasting rules and preferences the team
-- has taught her ("Fe wants bookings confirmed by text", "heat pump installs
-- are two people"). She writes and rewrites it herself, with the
-- update_notes tool, and it goes into what she reads every time she's asked
-- something. Reports › Claudia shows it, and every change to it.

CREATE TABLE IF NOT EXISTS claudia_notes (
  id          SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  content     TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO claudia_notes (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Every version, newest first on the report, with what prompted it.
CREATE TABLE IF NOT EXISTS claudia_notes_history (
  id           BIGSERIAL PRIMARY KEY,
  content      TEXT NOT NULL,
  reason       TEXT,
  request_id   UUID REFERENCES claudia_requests(id) ON DELETE SET NULL,
  asked_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  changed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_claudia_notes_history_changed ON claudia_notes_history (changed_at DESC);
