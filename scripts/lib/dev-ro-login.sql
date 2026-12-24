-- Copyright (C) 2026 Raimond Brookman and contributors
-- SPDX-License-Identifier: GPL-3.0-or-later
--
-- The login behind `pnpm dev:sql`, on the dev Postgres server only. dev.sh runs
-- this on every start. That also undoes what a query can change about its own
-- login: the password and the settings, for all databases or for one.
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

-- The published port asks for a password. The login has none, and one that it
-- sets itself has already expired; it can't change that date. Connections from
-- inside the container are trusted without a password.
ALTER ROLE gctp_ro WITH LOGIN PASSWORD NULL VALID UNTIL '-infinity'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE gctp_ro RESET ALL;
DO $$
DECLARE
  db name;
BEGIN
  FOR db IN
    SELECT d.datname
    FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase
    WHERE s.setrole = 'gctp_ro'::regrole
  LOOP
    EXECUTE format('ALTER ROLE gctp_ro IN DATABASE %I RESET ALL', db);
  END LOOP;
END
$$;
ALTER ROLE gctp_ro SET default_transaction_read_only = on;
ALTER ROLE gctp_ro SET statement_timeout = '30s';
GRANT pg_read_all_data TO gctp_ro;
COMMIT;
