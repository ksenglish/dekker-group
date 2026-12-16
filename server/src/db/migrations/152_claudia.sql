-- Claudia: Claude working inside the app as a team member.
--
-- Somebody hands Claudia a job the same way they would hand it to anyone:
-- a to-do assigned to her, or a job note with her ticked under Notify (which
-- is a to-do too, see utils/jobNoteNotify.js). The worker
-- (services/claudia/worker.js) picks each one up from here, does it, and
-- answers on the job and on the asker's To-Do List.
--
-- One row per to-do. Its tokens and cost are kept so the spend can be read
-- back against the console, and its tier and model so a few weeks of these
-- say whether the cheap model is doing the simple ones well enough.

-- When somebody was put on a to-do. Rows already there are left without one,
-- so switching Claudia on never digs up old to-dos to work through.
ALTER TABLE todo_assignees ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;
ALTER TABLE todo_assignees ALTER COLUMN assigned_at SET DEFAULT NOW();

CREATE TABLE IF NOT EXISTS claudia_requests (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  todo_id            UUID UNIQUE REFERENCES todos(id) ON DELETE SET NULL,
  job_id             UUID REFERENCES jobs(id) ON DELETE SET NULL,
  requested_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  request_text       TEXT NOT NULL,
  -- queued → working → done | failed. paused: the workspace's spend limit was
  -- reached; it goes back in the queue once the limit allows again.
  status             VARCHAR(20) NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued', 'working', 'done', 'failed', 'paused')),
  tier               VARCHAR(20) CHECK (tier IN ('simple', 'standard')),
  routed_by          VARCHAR(20) CHECK (routed_by IN ('rule', 'sort')),
  handed_up          BOOLEAN NOT NULL DEFAULT false,
  model              VARCHAR(60),
  reply              TEXT,
  -- What she changed, tool by tool: [{ tool, input, ok, summary }].
  actions            JSONB NOT NULL DEFAULT '[]'::jsonb,
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd           NUMERIC(10,5) NOT NULL DEFAULT 0,
  attempts           INTEGER NOT NULL DEFAULT 0,
  paused_notice_sent BOOLEAN NOT NULL DEFAULT false,
  error              TEXT,
  next_attempt_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at         TIMESTAMPTZ,
  finished_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_claudia_requests_queue
  ON claudia_requests (next_attempt_at) WHERE status IN ('queued', 'paused');
CREATE INDEX IF NOT EXISTS idx_claudia_requests_created ON claudia_requests (created_at DESC);
