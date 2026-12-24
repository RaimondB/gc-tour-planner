-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- The login behind `pnpm dev:sql`, on the dev Postgres server only. dev.sh runs
-- this on every start, so it also undoes any change made to the login.
--
-- Its privileges are the guard: pg_read_all_data reads every table, also in
-- databases created later, and writes none. The read-only setting only gives a
-- clearer error; a query can switch it off.

SET client_min_messages = warning;

BEGIN;
-- Two worktrees can start at once. Any fixed key will do.
SELECT pg_advisory_xact_lock(hashtext('gctp dev_ro_login'));

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gctp_ro') THEN
    CREATE ROLE gctp_ro;
  END IF;
END
$$;

-- Without a password the published port refuses it. Only connections from
-- inside the container are trusted.
ALTER ROLE gctp_ro WITH LOGIN PASSWORD NULL
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE gctp_ro RESET ALL;
ALTER ROLE gctp_ro SET default_transaction_read_only = on;
ALTER ROLE gctp_ro SET statement_timeout = '30s';
GRANT pg_read_all_data TO gctp_ro;
COMMIT;
