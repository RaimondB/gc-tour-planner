// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// A fresh, migrated PostGIS database for each integration spec file. The files
// of one run share one server in a container (global-setup.ts); startPostgres()
// copies its migrated database. Per CLAUDE.md and ADR rationale: integration
// tests hit a real database — never a mock.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createDb, type Database } from "@gctp/db";
import { sql, type Kysely } from "kysely";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { inject } from "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    postgresServerUrl: string;
  }
}

export interface PostgresFixture {
  url: string;
  db: Kysely<Database>;
}

export interface OwnPostgres extends PostgresFixture {
  container: StartedPostgreSqlContainer;
  /** Closes the connections and removes the container. */
  stop(): Promise<void>;
}

export const TEMPLATE_DATABASE = "gctp_test";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

/**
 * A new database on the run's shared server, with all migrations applied.
 * Settings of the database itself (ALTER DATABASE … SET) are not copied.
 */
export async function startPostgres(): Promise<PostgresFixture> {
  const serverUrl = inject("postgresServerUrl");
  if (!serverUrl) {
    throw new Error(
      "The shared test database is not running. Start integration tests with: pnpm --filter @gctp/api test:integration",
    );
  }
  const name = `t_${randomBytes(8).toString("hex")}`;
  await onServer(serverUrl, (db) =>
    sql`CREATE DATABASE ${sql.id(name)} TEMPLATE ${sql.id(TEMPLATE_DATABASE)}`.execute(
      db,
    ),
  );
  const url = databaseUrl(serverUrl, name);
  return { url, db: createDb({ url }) };
}

/** The database itself goes away with the server, at the end of the run. */
export async function stopPostgres(
  fix: PostgresFixture | undefined,
): Promise<void> {
  await fix?.db.destroy().catch(() => undefined);
}

/**
 * A server of its own, for a test that changes something server-wide, such as a
 * login: on the shared server it would also change that for the other files.
 */
export async function startOwnPostgres(): Promise<OwnPostgres> {
  const container = await new PostgreSqlContainer("postgis/postgis:16-3.4")
    .withDatabase(TEMPLATE_DATABASE)
    .withUsername("gctp")
    .withPassword("gctp")
    // Every spec file that runs at the same time has its own pools.
    .withCommand(["postgres", "-c", "max_connections=300"])
    .withSharedMemorySize(256 * 1024 * 1024)
    .withStartupTimeout(120_000)
    .start();

  try {
    const url = container.getConnectionUri();

    // Apply migrations via pnpm so we don't hard-code the .pnpm-store binary path.
    execFileSync("pnpm", ["--filter", "@gctp/db", "migrate:up"], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: url },
      stdio: "inherit",
    });

    const db = createDb({ url });
    return {
      container,
      url,
      db,
      async stop() {
        await db.destroy().catch(() => undefined);
        await container.stop();
      },
    };
  } catch (error) {
    await container.stop();
    throw error;
  }
}

/** Runs `work` on the server's `postgres` database, then disconnects. */
export async function onServer(
  serverUrl: string,
  work: (db: Kysely<Database>) => Promise<unknown>,
): Promise<void> {
  const db = createDb({
    url: databaseUrl(serverUrl, "postgres"),
    poolMax: 1,
  });
  try {
    await work(db);
  } finally {
    await db.destroy();
  }
}

function databaseUrl(serverUrl: string, name: string): string {
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return url.toString();
}
