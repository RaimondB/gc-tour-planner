// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Judging which caches are probably archived (ADR-0058) after an account's
// first large import. Postgres has no statistics on such an account yet, and
// compared each imported cache with all the others. Counts the rows it reads
// instead of the time it takes, so a busy machine makes no difference.

import { createDb, type Database } from "@gctp/db";
import { type Kysely, sql } from "kysely";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { GpxRepository } from "../../src/gpx/gpx.repository.js";
import { makeGpxService, makeUser } from "./integration-helpers.js";
import { largeGpx } from "./large-gpx.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const CACHES = 2_000;

let pg: PostgresFixture;
/** One connection, so that the rows it read can be counted at once. */
let db: Kysely<Database>;

beforeAll(async () => {
  pg = await startPostgres();
  db = createDb({ url: pg.url, poolMax: 1 });
  // A site in use: it has statistics, on another account. New ones don't come
  // by themselves during the test.
  await sql`ALTER TABLE caches SET (autovacuum_enabled = false)`.execute(db);
  await makeGpxService(db).ingest(
    await makeUser(db),
    "other.gpx",
    largeGpx({ caches: CACHES }),
  );
  await sql`ANALYZE`.execute(db);
});

afterAll(async () => {
  await db?.destroy();
  await stopPostgres(pg);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Rows of the caches table read so far through an account's index. */
async function rowsReadByAccount(): Promise<number> {
  await sql`SELECT pg_stat_force_next_flush()`.execute(db);
  const { rows } = await sql<{ read: string }>`
    SELECT idx_tup_read AS read FROM pg_stat_user_indexes
     WHERE indexrelname = 'caches_owner_idx'`.execute(db);
  return Number(rows[0]!.read);
}

it("doesn't compare every cache of a new account with all others", async () => {
  const owner = await makeUser(db);
  const before = await rowsReadByAccount();
  await makeGpxService(db).ingest(
    owner,
    "first.gpx",
    largeGpx({ caches: CACHES }),
  );
  const read = (await rowsReadByAccount()) - before;
  // All with all is 4,000,000 rows; a few rounds along the account's caches
  // is what it takes.
  expect(read).toBeLessThan((CACHES * CACHES) / 10);
});

it("doesn't do so either when the account grows by small files", async () => {
  const owner = await makeUser(db);
  const files = 8;
  const add = (i: number) =>
    makeGpxService(db).ingest(
      owner,
      "small.gpx",
      largeGpx({ caches: CACHES / files, prefix: `${i}` }),
    );
  for (let i = 1; i < files; i++) await add(i);
  const before = await rowsReadByAccount();
  await add(files);
  expect((await rowsReadByAccount()) - before).toBeLessThan(
    (CACHES * CACHES) / 10,
  );
});

it("refreshes the statistics only when they are far off", async () => {
  const refresh = vi.spyOn(GpxRepository.prototype, "refreshCacheStatistics");
  const owner = await makeUser(db);
  const add = (caches: number, prefix: string, shift = 0) =>
    makeGpxService(db).ingest(
      owner,
      "a.gpx",
      largeGpx({ caches, prefix, shift }),
    );
  await add(CACHES, "A");
  expect(refresh).toHaveBeenCalledTimes(1);
  await add(100, "B"); // new ones, in a large account
  await add(CACHES, "A", 0.1); // all moved
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("imports a file also when the statistics can't be refreshed", async () => {
  vi.spyOn(GpxRepository.prototype, "refreshCacheStatistics").mockRejectedValue(
    new Error("no"),
  );
  const result = await makeGpxService(db).ingest(
    await makeUser(db),
    "first.gpx",
    largeGpx({ caches: 1_000 }),
  );
  expect(result.cachesUpserted).toBe(1_000);
  expect(GpxRepository.prototype.refreshCacheStatistics).toHaveBeenCalled();
});
