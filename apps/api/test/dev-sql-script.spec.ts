// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// What `pnpm dev:sql` accepts and which psql command it runs. Runs the real
// scripts/dev-sql.sh in a scratch git checkout, with a stand-in for docker.
// What the login may do: integration/dev-sql.integration.spec.ts.

import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repo = fileURLToPath(new URL("../../..", import.meta.url));

const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\0' "$@" >"$CALL"
cat >"$CALL.stdin"
exit "\${DOCKER_EXIT:-0}"
`;

describe("scripts/dev-sql.sh", () => {
  let root: string;
  let checkout: string;
  let call: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "gctp-dev-sql-"));
    checkout = join(root, "checkout");
    call = join(root, "call");
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin/docker"), FAKE_DOCKER, { mode: 0o755 });
    mkdirSync(join(checkout, "scripts"), { recursive: true });
    for (const file of ["package.json", "scripts/dev-sql.sh", "scripts/lib"]) {
      cpSync(join(repo, file), join(checkout, file), { recursive: true });
    }
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: checkout, encoding: "utf8" });

  /** Adds a linked worktree, which has slot 2 when `slot` is set. */
  function linkedWorktree({ slot }: { slot: boolean }): string {
    const linked = join(root, "linked");
    git("worktree", "add", "-q", linked);
    if (slot) {
      const dir = join(checkout, ".git/gctp-dev-slots/2");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "worktree"), linked);
    }
    return linked;
  }

  function run(
    command: string,
    args: string[],
    { cwd = checkout, env = {} as Record<string, string> } = {},
  ) {
    const result = spawnSync(command, args, {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
      input: "select 'from stdin'",
      env: {
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        HOME: process.env.HOME, // corepack finds its pnpm under it
        CALL: call,
        ...env,
      },
    });
    const docker = existsSync(call)
      ? readFileSync(call, "utf8").split("\0").slice(0, -1)
      : undefined;
    return { ...result, docker };
  }

  const devSql = (args: string[], options?: Parameters<typeof run>[2]) =>
    run("scripts/dev-sql.sh", args, options);

  const psqlOn = (db: string, sql: string) => [
    ...["exec", "-T", "postgres", "psql", "-X", "-v", "ON_ERROR_STOP=1"],
    ...["-P", "pager=off", "-U", "gctp_ro", "-d", db, "-c", sql],
  ];

  it("runs the query as gctp_ro on the dev server, without stdin", () => {
    const { docker, status } = devSql(["SELECT 1"]);
    expect(docker?.slice(0, 3)).toEqual(["compose", "-p", "gctp-dev"]);
    expect(docker?.slice(5)).toEqual(psqlOn("gctp_dev", "SELECT 1"));
    expect(readFileSync(`${call}.stdin`, "utf8")).toBe("");
    expect(status).toBe(0);
  });

  it("uses the worktree's own database, or the main one with --main", () => {
    const cwd = linkedWorktree({ slot: true });
    expect(devSql(["SELECT 1"], { cwd }).docker?.slice(5)).toEqual(
      psqlOn("gctp_dev_s2", "SELECT 1"),
    );
    expect(devSql(["--main", "SELECT 1"], { cwd }).docker?.slice(5)).toEqual(
      psqlOn("gctp_dev", "SELECT 1"),
    );
  });

  it("follows the main checkout's database name from dev.env", () => {
    writeFileSync(
      join(checkout, "scripts/dev.env"),
      "POSTGRES_DB_DEV=renamed\n",
    );
    const expected = psqlOn("renamed", "SELECT 1");
    for (const args of [["SELECT 1"], ["--main", "SELECT 1"]]) {
      expect(devSql(args).docker?.slice(5)).toEqual(expected);
    }
    const cwd = linkedWorktree({ slot: true });
    expect(devSql(["--main", "SELECT 1"], { cwd }).docker?.slice(5)).toEqual(
      expected,
    );
  });

  it.each([
    ["no argument", []],
    ["an empty argument", [""]],
    ["only --main", ["--main"]],
    ["two queries", ["SELECT 1", "SELECT 2"]],
    ["a psql option", ["-U", "gctp"]],
    ["an option after --main", ["--main", "-U", "gctp"]],
    ["an unknown option", ["--version"]],
    ["an unknown option after --main", ["--main", "-l"]],
    ["a second --main", ["--main", "--main"]],
  ])("prints the usage for %s", (_, args) => {
    const { docker, status, stderr } = devSql(args);
    expect(stderr).toContain('usage: pnpm dev:sql [--main] "SELECT ..."');
    expect(status).toBe(2);
    expect(docker).toBeUndefined();
  });

  it("prints the usage for --help, also through pnpm", () => {
    for (const result of [
      devSql(["--help"]),
      run("pnpm", ["dev:sql", "--help"]),
    ]) {
      expect(result.stdout).toContain("usage: pnpm dev:sql");
      expect(result.status).toBe(0);
      expect(result.docker).toBeUndefined();
    }
  });

  it("takes SQL that starts with a comment line", () => {
    const query = "--main\nSELECT 1";
    expect(devSql([query]).docker?.slice(5)).toEqual(psqlOn("gctp_dev", query));
  });

  it.each([["\\! id"], ["\\c - gctp"], ["\\"]])(
    "refuses the psql command %s",
    (sql) => {
      for (const args of [[sql], ["--main", sql]]) {
        const { docker, status, stderr } = devSql(args);
        expect(stderr).toContain("psql commands");
        expect(status).toBe(2);
        expect(docker).toBeUndefined();
      }
    },
  );

  // psql reads `-d` as a connection string when it looks like one, and then
  // its user wins over `-U`.
  it("refuses a database name that is a connection string", () => {
    const { docker, status } = devSql(["SELECT 1"], {
      env: { POSTGRES_DB_DEV: "user=gctp dbname=gctp_dev" },
    });
    expect(status).toBe(1);
    expect(docker).toBeUndefined();
  });

  it("says to run pnpm dev in a worktree without a slot", () => {
    const cwd = linkedWorktree({ slot: false });
    const { docker, status, stderr } = devSql(["SELECT 1"], { cwd });
    expect(stderr).toContain("no dev slot yet: run 'pnpm dev' first");
    expect(status).toBe(1);
    expect(docker).toBeUndefined();
  });

  it("reads the main database from a worktree without a slot", () => {
    writeFileSync(
      join(checkout, "scripts/dev.env"),
      "POSTGRES_DB_DEV=renamed\n",
    );
    const cwd = linkedWorktree({ slot: false });
    const { docker, status } = devSql(["--main", "SELECT 1"], { cwd });
    expect(docker?.slice(5)).toEqual(psqlOn("renamed", "SELECT 1"));
    expect(status).toBe(0);
    expect(existsSync(join(checkout, ".git/gctp-dev-slots"))).toBe(false);
  });

  it("points to pnpm dev only when psql could not connect", () => {
    const noConnection = devSql(["SELECT 1"], { env: { DOCKER_EXIT: "2" } });
    expect(noConnection.stderr).toContain("run 'pnpm dev' once");
    expect(noConnection.status).toBe(2);
    const sqlError = devSql(["SELEC 1"], { env: { DOCKER_EXIT: "1" } });
    expect(sqlError.stderr).not.toContain("pnpm dev");
    expect(sqlError.status).toBe(1);
  });

  // pnpm 9 pastes the arguments into a shell command between double quotes, so
  // `$(…)` in a query would run on the host, before the script even starts.
  it.each([
    ["$(touch PWNED)"],
    ["SELECT `touch PWNED`"],
    ["SELECT $$a$$, '$HOME'"],
    ["SELECT 1\nPNPM_ARGS\ntouch PWNED"],
    [`SELECT 'a"b' AS "c", E'\\\\n', '" "', 'é'`],
    ["-- a comment\nSELECT 1"],
  ])("gets the query unchanged through pnpm: %s", (sql) => {
    const { docker, status } = run("pnpm", ["dev:sql", "--main", sql]);
    expect(docker?.slice(5)).toEqual(psqlOn("gctp_dev", sql));
    expect(existsSync(join(checkout, "PWNED"))).toBe(false);
    expect(status).toBe(0);
  });

  it("checks the arguments that come through pnpm too", () => {
    for (const args of [[], ["SELECT 1", "SELECT 2"], ["\\! id"]]) {
      const { docker, status } = run("pnpm", ["dev:sql", ...args]);
      expect(status).toBe(2);
      expect(docker).toBeUndefined();
    }
  });
});
