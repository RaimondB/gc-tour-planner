// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Starts the Postgres server that all integration spec files of one run share.
// startPostgres() in postgres-fixture.ts copies its migrated database.

import { sql } from "kysely";
import type { TestProject } from "vitest/node";
import {
  onServer,
  startOwnPostgres,
  TEMPLATE_DATABASE,
} from "./postgres-fixture.js";

export default async function setup(
  project: TestProject,
): Promise<() => Promise<void>> {
  const server = await startOwnPostgres();
  try {
    // Postgres can't copy a database that somebody is connected to.
    await server.db.destroy();
    await onServer(server.url, (db) =>
      sql`ALTER DATABASE ${sql.id(TEMPLATE_DATABASE)} WITH ALLOW_CONNECTIONS false`.execute(
        db,
      ),
    );
    project.provide("postgresServerUrl", server.url);
  } catch (error) {
    await server.stop();
    throw error;
  }
  return async () => {
    // Vitest prints the seed only at the start, far above a failure.
    console.log(
      `Order of the tests: --sequence.seed=${project.config.sequence.seed}`,
    );
    await server.stop();
  };
}
