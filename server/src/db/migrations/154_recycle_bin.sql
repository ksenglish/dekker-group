-- The recycle bin.
--
-- Admins can delete again (#5 had kept that to a super admin), and nothing
-- they delete is lost: it goes into the bin, and a super admin can put it
-- back from Reports › Recycle bin.
--
-- How: a delete made through one of the app's delete buttons runs with two
-- session settings (see utils/recycleContext.js and db/pool.js):
--   dekker.delete_group  one id per press of a delete button
--   dekker.deleted_by    who pressed it
-- With those set, a trigger on every table copies each row as it is deleted,
-- including everything the database deletes along with it (a customer's
-- jobs, a job's notes and line items, and so on). Rows that only pointed at
-- what was deleted, and were left with an empty link (ON DELETE SET NULL),
-- are noted too, so putting it back links them up again.
--
-- With the settings absent, which is every other delete the app does (a
-- quote's lines rewritten on save, a to-do's assignees replaced), the
-- triggers do nothing.

CREATE TABLE IF NOT EXISTS recycle_groups (
  id           UUID PRIMARY KEY,
  deleted_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  deleted_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  action       TEXT,
  restored_at  TIMESTAMPTZ,
  restored_by  UUID REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_recycle_groups_deleted ON recycle_groups (deleted_at DESC);

CREATE TABLE IF NOT EXISTS recycle_rows (
  id          BIGSERIAL PRIMARY KEY,
  group_id    UUID NOT NULL REFERENCES recycle_groups(id) ON DELETE CASCADE,
  table_name  TEXT NOT NULL,
  -- 1 for the row the button deleted, more for rows deleted along with it.
  depth       INTEGER NOT NULL,
  row_data    JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recycle_rows_group ON recycle_rows (group_id);

CREATE TABLE IF NOT EXISTS recycle_relinks (
  id           BIGSERIAL PRIMARY KEY,
  group_id     UUID NOT NULL REFERENCES recycle_groups(id) ON DELETE CASCADE,
  table_name   TEXT NOT NULL,
  column_name  TEXT NOT NULL,
  column_type  TEXT NOT NULL,
  value        TEXT NOT NULL,
  row_ids      TEXT[] NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recycle_relinks_group ON recycle_relinks (group_id);

CREATE OR REPLACE FUNCTION recycle_group() RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE
  g UUID := NULLIF(current_setting('dekker.delete_group', true), '')::uuid;
BEGIN
  IF g IS NOT NULL THEN
    INSERT INTO recycle_groups (id, deleted_by, action)
    VALUES (g,
            NULLIF(current_setting('dekker.deleted_by', true), '')::uuid,
            NULLIF(current_setting('dekker.delete_action', true), ''))
    ON CONFLICT (id) DO NOTHING;
  END IF;
  RETURN g;
END $$;

-- After a row goes: keep a copy of it.
CREATE OR REPLACE FUNCTION recycle_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  g UUID;
BEGIN
  IF COALESCE(current_setting('dekker.delete_group', true), '') = '' THEN
    RETURN OLD;
  END IF;
  g := recycle_group();
  INSERT INTO recycle_rows (group_id, table_name, depth, row_data)
  VALUES (g, TG_TABLE_NAME, pg_trigger_depth(), to_jsonb(OLD));
  RETURN OLD;
END $$;

-- Before a row goes: note the rows that point at it and will be left with an
-- empty link, so that restoring it can link them back.
CREATE OR REPLACE FUNCTION recycle_note_links() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  g UUID;
  fk RECORD;
  ids TEXT[];
  v TEXT;
BEGIN
  IF COALESCE(current_setting('dekker.delete_group', true), '') = '' THEN
    RETURN OLD;
  END IF;
  g := recycle_group();
  FOR fk IN
    SELECT cl.relname AS tbl, a.attname AS col, pa.attname AS pcol,
           format_type(a.atttypid, a.atttypmod) AS coltype
      FROM pg_constraint c
      JOIN pg_class cl ON cl.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = cl.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[1]
     WHERE c.contype = 'f' AND c.confrelid = TG_RELID AND c.confdeltype = 'n'
       AND array_length(c.conkey, 1) = 1
       AND cl.relname NOT LIKE 'recycle\_%'
       AND EXISTS (SELECT 1 FROM pg_attribute ia
                    WHERE ia.attrelid = c.conrelid AND ia.attname = 'id' AND NOT ia.attisdropped)
  LOOP
    v := to_jsonb(OLD) ->> fk.pcol;
    CONTINUE WHEN v IS NULL;
    EXECUTE format('SELECT array_agg(id::text) FROM %I WHERE %I::text = $1', fk.tbl, fk.col)
      INTO ids USING v;
    IF ids IS NOT NULL THEN
      INSERT INTO recycle_relinks (group_id, table_name, column_name, column_type, value, row_ids)
      VALUES (g, fk.tbl, fk.col, fk.coltype, v, ids);
    END IF;
  END LOOP;
  RETURN OLD;
END $$;

-- Puts the two triggers on every table that hasn't got them. Run again at
-- start-up, so tables added by later migrations are covered too.
CREATE OR REPLACE FUNCTION recycle_install() RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
  t RECORD;
  n INTEGER := 0;
BEGIN
  FOR t IN
    SELECT c.relname
      FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public' AND c.relkind = 'r'
       AND c.relname NOT IN ('migrations', 'settings', 'refresh_tokens', 'active_timers')
       AND c.relname NOT LIKE 'recycle\_%'
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'recycle_capture'
                    AND tgrelid = format('public.%I', t.relname)::regclass) THEN
      EXECUTE format('CREATE TRIGGER recycle_capture AFTER DELETE ON %I
                      FOR EACH ROW EXECUTE FUNCTION recycle_capture()', t.relname);
      EXECUTE format('CREATE TRIGGER recycle_note_links BEFORE DELETE ON %I
                      FOR EACH ROW EXECUTE FUNCTION recycle_note_links()', t.relname);
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END $$;

SELECT recycle_install();
