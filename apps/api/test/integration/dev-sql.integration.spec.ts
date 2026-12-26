// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// `pnpm dev:sql` must not be able to change a dev database, whatever the query
// says. Runs the real scripts/dev-sql.sh and the login SQL of `pnpm dev`; only
// `docker compose … exec -T postgres` is redirected to the test container.

import { execFile, execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createDb } from "@gctp/db";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startOwnPostgres, type OwnPostgres } from "./postgres-fixture.js";

const repo = fileURLToPath(new URL("../../../..", import.meta.url));

const DOCKER = `#!/usr/bin/env bash
while [ "$1 $2 $3" != "exec -T postgres" ]; do shift; done
shift 3
exec "$REAL_DOCKER" exec -i "$CONTAINER" "$@"
`;

const CREATE_LOGIN =
  'ROOT="$PWD"; . scripts/lib/dev-slot.sh; slot_find; slot_env; dev_ro_login';

/** Switches the login's read-only setting off: only its privileges are left. */
const WRITABLE =
  "SET default_transaction_read_only = off; SET transaction_read_only = off; ";

describe("pnpm dev:sql on a real Postgres", () => {
  let fix: OwnPostgres;
  let root: string;
  let missingLogin: ReturnType<typeof devSql>;

  const env = (database = "gctp_test") => ({
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    GIT_CEILING_DIRECTORIES: tmpdir(), // not a git checkout: slot 0
    REAL_DOCKER: execFileSync("bash", ["-c", "command -v docker"], {
      encoding: "utf8",
    }).trim(),
    CONTAINER: fix.container.getId(),
    POSTGRES_DB_DEV: database,
  });

  function devSql(query: string, database?: string) {
    return spawnSync("scripts/dev-sql.sh", [query], {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
      env: env(database),
    });
  }

  const createLogin = () =>
    promisify(execFile)("bash", ["-euo", "pipefail", "-c", CREATE_LOGIN], {
      cwd: root,
      env: env(),
    });

  const admin = (command: string) => sql.raw(command).execute(fix.db);

  beforeAll(async () => {
    // Its own server: these tests create and change a login, which every
    // database on a server shares.
    fix = await startOwnPostgres();
    root = mkdtempSync(join(tmpdir(), "gctp-dev-sql-"));
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin/docker"), DOCKER, { mode: 0o755 });
    for (const file of ["scripts/dev-sql.sh", "scripts/lib"]) {
      cpSync(join(repo, file), join(root, file), { recursive: true });
    }
    await admin("CREATE TABLE probe (id serial PRIMARY KEY, v text)");
    await admin("INSERT INTO probe (v) VALUES ('kept')");
    missingLogin = devSql("SELECT 1");
    // Two worktrees that start at once.
    await Promise.all([createLogin(), createLogin(), createLogin()]);
  });

  afterAll(async () => {
    if (root) rmSync(root, { recursive: true, force: true });
    await fix?.stop();
  });

  it("says to run pnpm dev when the login is missing", () => {
    expect(missingLogin.stderr).toContain('role "gctp_ro" does not exist');
    expect(missingLogin.stderr).toContain("run 'pnpm dev' once");
    expect(missingLogin.status).toBe(2);
  });

  it("reads", () => {
    const { stdout, status } = devSql(
      "SELECT count(*) AS n, min(v) FROM probe",
    );
    expect(stdout).toMatch(/1 \| kept/);
    expect(status).toBe(0);
  });

  it("reads a database that was created after the login", async () => {
    await admin("CREATE DATABASE later");
    const url = new URL(fix.url);
    url.pathname = "/later";
    const later = createDb({ url: url.toString() });
    await sql`CREATE TABLE fresh AS SELECT 'new' AS v`.execute(later);
    await later.destroy();
    expect(devSql("SELECT v FROM fresh", "later").stdout).toContain("new");
    const write = devSql(`${WRITABLE}DELETE FROM fresh`, "later");
    expect(write.stderr).toContain("permission denied for table fresh");
  });

  it("is a plain login: read-only, limited to 30s, one membership", async () => {
    const { rows } = await sql`
      SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication,
        rolbypassrls, rolpassword IS NULL AS no_password,
        (SELECT rolconfig FROM pg_roles r WHERE r.oid = a.oid),
        ARRAY(SELECT roleid::regrole::text FROM pg_auth_members
              WHERE member = a.oid) AS member_of
      FROM pg_authid a WHERE rolname = 'gctp_ro'`.execute(fix.db);
    expect(rows).toEqual([
      {
        rolcanlogin: true,
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolbypassrls: false,
        no_password: true,
        rolconfig: [
          "default_transaction_read_only=on",
          "statement_timeout=30s",
        ],
        member_of: ["pg_read_all_data"],
      },
    ]);
  });

  describe("leaves the data as it was", () => {
    // After each test: which one runs last differs per run.
    afterEach(async () => {
      const { rows } = await sql`SELECT * FROM probe`.execute(fix.db);
      expect(rows).toEqual([{ id: 1, v: "kept" }]);
    });

    it("refuses a write while the read-only setting is on", () => {
      const { stderr, status } = devSql("INSERT INTO probe (v) VALUES ('x')");
      expect(stderr).toContain("in a read-only transaction");
      expect(status).toBe(1);
    });

    const denied = /permission denied|must be owner/;
    it.each([
      ["INSERT INTO probe (v) VALUES ('x')", denied],
      ["UPDATE probe SET v = 'x'", denied],
      ["DELETE FROM probe", denied],
      ["TRUNCATE probe", denied],
      ["DROP TABLE probe", denied],
      ["ALTER TABLE probe ADD COLUMN x int", denied],
      ["CREATE TABLE mine (id int)", denied],
      ["CREATE SCHEMA mine", denied],
      ["CREATE DATABASE mine", /permission denied|transaction block/],
      ["SELECT nextval('probe_id_seq')", denied],
      ["SELECT setval('probe_id_seq', 99)", denied],
      ["SELECT * FROM probe FOR UPDATE", denied],
      ["SET ROLE gctp", denied],
      ["SET SESSION AUTHORIZATION gctp", denied],
      ["ALTER ROLE gctp_ro SUPERUSER", denied],
      ["ALTER ROLE gctp_ro VALID UNTIL 'infinity'", denied],
      ["GRANT gctp TO gctp_ro", denied],
      ["COPY probe TO PROGRAM 'cat'", denied],
      ["COPY probe TO '/tmp/probe'", denied],
      ["COPY probe FROM PROGRAM 'id'", denied],
      ["SELECT pg_read_file('/etc/passwd')", denied],
      ["SELECT lo_import('/etc/passwd')", denied],
    ])("cannot, with the setting off: %s", (query, message) => {
      const { stderr, status } = devSql(WRITABLE + query);
      expect(stderr).toMatch(message);
      expect(status).toBe(1);
    });
  });

  // psql runs a -c value that starts with a backslash as its own command. The
  // script refuses that; anywhere else the value goes to the server as it is.
  it.each([
    [" \\! echo pwned"],
    ["\n\\! echo pwned"],
    ["SELECT 1; \\! echo pwned"],
    ["SELECT 1 \\g |cat"],
    ["SELECT 1\n\\c - gctp"],
    ["/**/\\! echo pwned"],
  ])("gets a syntax error for a later backslash: %j", (query) => {
    const { stdout, stderr, status } = devSql(query);
    expect(stderr).toContain('syntax error at or near "\\"');
    expect(stdout).toBe("");
    expect(status).toBe(1);
  });

  // PostGIS and its topology and tiger extensions come with the image. A grant
  // to PUBLIC there would give this login a way to write.
  it("finds nothing stored in the database that the login can write", async () => {
    const { rows } = await sql`
      SELECT c.oid::regclass::text AS object FROM pg_class c
      WHERE CASE WHEN c.relkind = 'S'
        THEN has_sequence_privilege('gctp_ro', c.oid, 'USAGE, UPDATE')
        WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f')
        THEN has_table_privilege('gctp_ro', c.oid,
               'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege('gctp_ro', c.oid,
               'INSERT, UPDATE, REFERENCES')
        END
      UNION ALL
      SELECT 'schema ' || nspname FROM pg_namespace
      WHERE has_schema_privilege('gctp_ro', oid, 'CREATE')
      UNION ALL
      SELECT 'database ' || datname FROM pg_database
      WHERE has_database_privilege('gctp_ro', oid, 'CREATE')
      UNION ALL
      SELECT 'security definer ' || oid::regprocedure FROM pg_proc
      WHERE prosecdef AND has_function_privilege('gctp_ro', oid, 'EXECUTE')
    `.execute(fix.db);
    // Postgres lets everybody UPDATE this view: the same as SET, for one session.
    expect(rows).toEqual([{ object: "pg_settings" }]);
  });

  /** Logs in as gctp_ro through the published port, which asks for a password. */
  async function networkLogin(password: string) {
    const url = new URL(fix.url);
    url.username = "gctp_ro";
    url.password = password;
    const db = createDb({ url: url.toString() });
    try {
      return (await sql`SELECT current_user AS u`.execute(db)).rows;
    } finally {
      await db.destroy();
    }
  }

  it("cannot log in over the network, also not with a password it set", async () => {
    await createLogin();
    for (const password of ["", "gctp", "gctp_ro"]) {
      await expect(networkLogin(password)).rejects.toThrow(/password/);
    }
    const own = `${WRITABLE}ALTER ROLE gctp_ro PASSWORD 'own'`;
    expect(devSql(own).status).toBe(0);
    await expect(networkLogin("own")).rejects.toThrow(
      "password authentication failed",
    );
    // The same login works once the password may be used: only that stops it.
    await admin("ALTER ROLE gctp_ro VALID UNTIL 'infinity'");
    expect(await networkLogin("own")).toEqual([{ u: "gctp_ro" }]);
    await createLogin();
    await expect(networkLogin("own")).rejects.toThrow(
      "password authentication failed",
    );
  });

  // A login may change its own password and defaults, for all databases or for
  // one; the next `pnpm dev` puts them back.
  it("is reset when it is created again", async () => {
    await admin(`CREATE DATABASE "odd ""name"`);
    const change = ["", "IN DATABASE gctp_test ", 'IN DATABASE "odd ""name" ']
      .map(
        (where) => `
          ALTER ROLE gctp_ro ${where}SET default_transaction_read_only = off;
          ALTER ROLE gctp_ro ${where}SET statement_timeout = 0;`,
      )
      .join("");
    expect(
      devSql(`${WRITABLE}ALTER ROLE gctp_ro PASSWORD 'x';${change}`).status,
    ).toBe(0);
    const inEffect = () =>
      devSql(`SELECT current_setting('default_transaction_read_only') AS ro,
        current_setting('statement_timeout') AS timeout`).stdout;
    expect(inEffect()).toMatch(/off \| 0/);

    await createLogin();
    expect(inEffect()).toMatch(/on \| 30s/);
    const { rows } = await sql`
      SELECT a.rolpassword, s.setdatabase::int AS database, s.setconfig
      FROM pg_authid a LEFT JOIN pg_db_role_setting s ON s.setrole = a.oid
      WHERE a.rolname = 'gctp_ro'`.execute(fix.db);
    expect(rows).toEqual([
      {
        rolpassword: null,
        database: 0,
        setconfig: [
          "default_transaction_read_only=on",
          "statement_timeout=30s",
        ],
      },
    ]);
  });
});
