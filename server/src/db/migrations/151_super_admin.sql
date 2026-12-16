-- Super admin: the one level that can delete.
--
-- Admin used to be able to do everything, deleting included — a customer, a
-- job, a quote, a whole folder of supplier documents, gone with one press and
-- no way back. Admin stays what it was in every other respect (see every
-- requireRole('admin') in the routes), and deleting moves up to a super admin.
--
-- A super admin is an admin with this flag, rather than a role of its own, so
-- the hundred-odd places that already ask "is this an admin" keep their answer
-- for both, and only the deletes ask the new question
-- (middleware/auth.js → requireSuperAdmin).
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  -- Only an admin can be a super admin: the flag on anybody else would be a
  -- delete button on an account that cannot reach the pages it is on.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_super_admin_is_admin') THEN
    ALTER TABLE users ADD CONSTRAINT users_super_admin_is_admin
      CHECK (NOT is_super_admin OR role = 'admin');
  END IF;
END $$;

-- Who starts as one: the owner's account, which is the one the README has
-- everybody create first. Every other admin stays an admin.
UPDATE users SET is_super_admin = true
 WHERE LOWER(email) = 'kyle@dekkergroup.co.nz' AND role = 'admin'
   AND NOT EXISTS (SELECT 1 FROM users WHERE is_super_admin);

-- And if that account is not there (a copy of the database, a renamed
-- address), the longest-standing active admin, so there is always somebody
-- who can delete and hand the flag on. Nobody at all would leave deleting
-- impossible, with no screen able to fix it.
UPDATE users SET is_super_admin = true
 WHERE id = (SELECT id FROM users WHERE role = 'admin' AND COALESCE(is_active, true)
              ORDER BY created_at, id LIMIT 1)
   AND NOT EXISTS (SELECT 1 FROM users WHERE is_super_admin);
