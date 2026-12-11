# Backup and restore — Dekker App

## What is backed up, and where

| What | How | Where | Kept |
|---|---|---|---|
| Database (everything: customers, jobs, quotes, invoices, users, settings) | Nightly GitHub Action (`.github/workflows/db-backup.yml`), 2am NZ | R2 backup bucket, `db/daily/` | 30 days |
| Database, monthly | Same run, on the 1st | R2 backup bucket, `db/monthly/` | 13 months |
| Job attachments (drawings, photos) | Same run copies new files across; never deletes | R2 backup bucket, `files/` | Forever |
| Render's own database backups | Render, if on a paid plan | Render dashboard | Per plan |
| Code | Git | GitHub | Full history |

Each night's database copy is **restored into a throwaway database and
checked** before it is uploaded, so a run that goes green has produced a backup
that is known to restore. A failed run emails the GitHub repository owner.

Backup files are encrypted (AES-256, gpg). **Without the passphrase they cannot
be opened, by anyone, including us.**

## One-time setup (about 20 minutes)

### 1. A read-only database login for backups

The backup only needs to read. In the Render dashboard, open the database,
copy the **External Database URL**, and run this against it (from any psql,
e.g. `"C:\Program Files\PostgreSQL\17\bin\psql.exe" "<external url>"`).
Pick a long random password:

```sql
CREATE ROLE backup_reader LOGIN PASSWORD '<long random password>';
GRANT pg_read_all_data TO backup_reader;
```

The backup URL is the external URL with `backup_reader:<password>` in place of
the user and password.

### 2. A separate backup bucket in Cloudflare R2

In Cloudflare → R2:

1. **Create bucket** `dekker-backups` (separate from the attachments bucket, so
   one mistake can't hit both).
2. Bucket → Settings → **Object lifecycle rules**:
   - prefix `db/daily/` → delete after **30 days**
   - prefix `db/monthly/` → delete after **400 days**
3. Bucket → Settings → **Bucket lock rules**: prefix `db/` → retain **30
   days**. Locked files can't be deleted or overwritten by anyone, including
   someone holding a stolen key, until the period is up.
4. R2 → **Manage API tokens** → create a token with **Object Read & Write**
   scoped to only `dekker-backups` and the attachments bucket. Note the Access
   Key ID and Secret Access Key.

### 3. A passphrase

Generate one (PowerShell):

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
```

**Save it in your password manager and somewhere offline (printed, in the
safe).** If it is lost, every backup is unreadable.

### 4. GitHub secrets

GitHub → the `dekker-group` repository → Settings → Secrets and variables →
Actions → New repository secret:

| Secret | Value |
|---|---|
| `BACKUP_DATABASE_URL` | The read-only URL from step 1 |
| `BACKUP_PASSPHRASE` | The passphrase from step 3 |
| `R2_ACCOUNT_ID` | Cloudflare account ID (same as Render's `R2_ACCOUNT_ID`) |
| `BACKUP_R2_ACCESS_KEY_ID` | From step 2.4 |
| `BACKUP_R2_SECRET_ACCESS_KEY` | From step 2.4 |
| `BACKUP_R2_BUCKET` | `dekker-backups` |
| `R2_ATTACHMENTS_BUCKET` | The live attachments bucket (same as Render's `R2_BUCKET`) |

### 5. Run it once

GitHub → Actions → **Nightly database backup** → **Run workflow**. It should go
green in a few minutes, and `db/daily/dekker-<date>.dump.gpg` should appear in
the bucket.

## Restoring

### Get a backup file

Cloudflare → R2 → `dekker-backups` → `db/daily/` → download the newest
`dekker-YYYY-MM-DD.dump.gpg` (or an older one, if the newest already contains
the damage).

### Decrypt it

Git Bash (comes with Git for Windows):

```bash
gpg --decrypt --output dekker.dump dekker-YYYY-MM-DD.dump.gpg
```

It asks for the passphrase.

### Option A: the database is damaged, Render is fine

1. Render → database → **Create a new database** (don't overwrite the
   damaged one, as you may want things from it). Same region, plan and Postgres
   version.
2. Restore into it:
   ```bash
   "/c/Program Files/PostgreSQL/17/bin/pg_restore" --no-owner --no-privileges -d "<new database external URL>" dekker.dump
   ```
   Use a `pg_restore` at least as new as the Postgres version the backup came from.
3. Render → the `dekker-group` web service → Environment → set `DATABASE_URL`
   to the new database's **internal** URL. The service redeploys.
4. Sign in and check recent jobs, quotes and invoices.

### Option B: Render is gone or locked out

1. New Postgres anywhere (Render on a new account, Neon, Supabase, Railway,
   AWS RDS), Postgres 16 or newer. Restore as in A.2.
2. Deploy the app from GitHub. `render.yaml` (Render) and `railway.json`
   (Railway) both describe the build. Set the environment variables:
   `DATABASE_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET` (new random values, which
   just means everyone signs in again), `NODE_ENV=production`, `CLIENT_URL`,
   and the R2, email, Xero and AI keys from your password manager. The full
   list is in `server/.env.example`.
3. If `app.dekkerair.co.nz` must point somewhere new, change its DNS record in
   Cloudflare.
4. Attachments: point `R2_BUCKET` at the live bucket. If that bucket is lost,
   copy `files/` from `dekker-backups` into a new bucket first.

### Restore drill — once a quarter

Restore last night's backup into a scratch database (Option A, step 2, into a
local Postgres or a throwaway Render database), sign in to a local copy of the
app against it, and check that a recent job looks right. Then delete the
scratch database. The nightly run already proves the file restores; the drill
proves **you** can do it, with the passphrase you actually have.
