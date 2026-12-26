// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// FR-I22 / ADR-0049 data freshness: each cache's `dataDate` on the /caches
// wire shape, and Adventure Lab sync coverage of an area. Real PostGIS via
// Testcontainers — no mocks.

import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Caches } from "@gctp/shared";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { CachesService } from "../../src/caches/caches.service.js";
import { AL_SYNC_FILENAME } from "../../src/gpx/import-names.js";
import { AdventureLabSyncCoverageRepository } from "../../src/sources/adventure-lab/al-sync-coverage.repository.js";
import {
  fakeWalkingQueue,
  makeGpxService,
  makeUser,
} from "./integration-helpers.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

function gpx(code: string, lng: number, time: string | null): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1"
     version="1.0" creator="test">
  ${time ? `<time>${time}</time>` : ""}
  <wpt lat="52.0" lon="${lng}">
    <name>${code}</name>
    <groundspeak:cache id="${code}" available="True" archived="False">
      <groundspeak:name>${code}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>
</gpx>`;
}

describe("data freshness (FR-I22)", () => {
  let pg: PostgresFixture;
  let ownerId: string;
  let otherId: string;
  let coverage: AdventureLabSyncCoverageRepository;

  beforeAll(async () => {
    pg = await startPostgres();
    coverage = new AdventureLabSyncCoverageRepository(pg.db);
  });

  beforeEach(async () => {
    ownerId = await makeUser(pg.db);
    otherId = await makeUser(pg.db);
  });

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("a cache's dataDate is its PQ date, else when an import last carried it", async () => {
    const gpxService = makeGpxService(pg.db);
    await gpxService.ingest(
      ownerId,
      "pq.gpx",
      gpx("GCFRESH1", 5.0, "2026-05-24T08:00:00Z"),
      {},
    );
    await gpxService.ingest(
      ownerId,
      "loose.gpx",
      gpx("GCFRESH2", 5.001, null),
      {},
    );
    const caches = new CachesService(
      new CachesRepository(pg.db),
      fakeWalkingQueue(),
    );
    const list = await caches.list(ownerId, {
      center: [5.0, 52.0],
      radiusM: 2000,
    } as never);
    const byCode = new Map(
      list.caches.map((c) => [c.code, Caches.toCacheSummary(c)] as const),
    );
    expect(byCode.get("GCFRESH1")?.dataDate).toBe("2026-05-24");
    expect(byCode.get("GCFRESH2")?.dataDate).toBe(
      new Date().toISOString().slice(0, 10),
    );
  });

  it("the latest import skips Adventure Lab syncs", async () => {
    const gpxService = makeGpxService(pg.db);
    await gpxService.ingest(
      ownerId,
      "loose.gpx",
      gpx("GCFRESH2", 5.001, null),
      {},
    );
    await gpxService.ingest(
      ownerId,
      AL_SYNC_FILENAME,
      gpx("GCFRESH3", 5.002, "2026-06-01T08:00:00Z"),
      {},
    );
    // A Pocket Query zip uploads its waypoints file last; it carries no caches.
    await gpxService.ingest(
      ownerId,
      "9999-wpts.gpx",
      `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0" version="1.0" creator="test">
  <wpt lat="52.0" lon="5.0"><name>PKFRES1</name><desc>Parking</desc><sym>Parking Area</sym></wpt>
</gpx>`,
      {},
    );
    const latest = await gpxService.latestImport(ownerId);
    expect(latest).toMatchObject({ filename: "loose.gpx", exportedAt: null });
    expect(await gpxService.latestImport(otherId)).toBeNull();
  });

  const center: [number, number] = [5.66, 52.04];

  it("a synced circle covers itself, and a quarter of one twice as wide", async () => {
    await coverage.record(ownerId, { center, radiusM: 1000 });
    const same = await coverage.coverage(
      ownerId,
      { center, radiusM: 1000 },
      14,
    );
    expect(same.coveredFraction).toBeGreaterThan(0.98);
    expect(same.lastSyncedAt).toBeInstanceOf(Date);
    const wider = await coverage.coverage(
      ownerId,
      { center, radiusM: 2000 },
      14,
    );
    expect(wider.coveredFraction).toBeCloseTo(0.25, 1);
  });

  it("is per owner", async () => {
    await coverage.record(ownerId, { center, radiusM: 1000 });
    const r = await coverage.coverage(otherId, { center, radiusM: 1000 }, 14);
    expect(r).toEqual({ coveredFraction: 0, lastSyncedAt: null });
  });

  it("a sync older than the window no longer covers, but still tells when", async () => {
    await coverage.record(ownerId, { center, radiusM: 1000 });
    await sql`UPDATE adventure_lab_sync_areas SET synced_at = now() - interval '20 days' WHERE owner_id = ${ownerId}`.execute(
      pg.db,
    );
    const r = await coverage.coverage(ownerId, { center, radiusM: 1000 }, 14);
    expect(r.coveredFraction).toBe(0);
    expect(r.lastSyncedAt).toBeInstanceOf(Date);
  });

  it("drops rows past the 60-day retention on the next sync", async () => {
    await coverage.record(ownerId, { center, radiusM: 1000 });
    // Every row in this file's database, also those of the other tests.
    await sql`UPDATE adventure_lab_sync_areas SET synced_at = now() - interval '61 days'`.execute(
      pg.db,
    );
    await coverage.record(otherId, { center, radiusM: 500 });
    const rows = await pg.db
      .selectFrom("adventure_lab_sync_areas")
      .select("owner_id")
      .execute();
    expect(rows).toEqual([{ owner_id: otherId }]);
  });

  it("the data-age grid counts the owner's own active caches, and only those", async () => {
    const gpxService = makeGpxService(pg.db);
    const codes = ["GCAGE1", "GCAGE2", "GCAGE3", "GCAGE4", "GCAGE5", "GCAGE6"];
    for (const [i, code] of codes.entries()) {
      await gpxService.ingest(
        ownerId,
        `age-${i}.gpx`,
        gpx(code, 7.0 + i * 0.001, "2026-05-24T08:00:00Z"),
        {},
      );
    }
    await gpxService.ingest(
      otherId,
      "other.gpx",
      gpx("GCAGEX", 7.002, null),
      {},
    );
    const idOf = async (code: string) =>
      (
        await pg.db
          .selectFrom("caches")
          .select("id")
          .where("code", "=", code)
          .where("owner_id", "=", ownerId)
          .executeTakeFirstOrThrow()
      ).id;
    await pg.db
      .updateTable("caches")
      .set({ archived: true })
      .where("id", "=", await idOf("GCAGE3"))
      .execute();
    await pg.db
      .updateTable("caches")
      .set({ disabled: true })
      .where("id", "=", await idOf("GCAGE4"))
      .execute();
    await pg.db
      .updateTable("caches")
      .set({ type: "Adventure Lab" })
      .where("id", "=", await idOf("GCAGE5"))
      .execute();
    await pg.db
      .insertInto("cache_finds")
      .values({
        cache_id: await idOf("GCAGE6"),
        user_id: ownerId,
        source: "manual",
      })
      .execute();

    const caches = new CachesService(
      new CachesRepository(pg.db),
      fakeWalkingQueue(),
    );
    const view = { west: 6.99, south: 51.99, east: 7.01, north: 52.01 };
    const grid = await caches.freshnessGrid(ownerId, { ...view, res: 7 });
    const counted = grid.cells.reduce((n, c) => n + c.count, 0);
    expect(counted).toBe(2); // GCAGE1 + GCAGE2; not archived/disabled/AL/found, not the other user's
    expect(grid.cells.every((c) => c.oldestDate === "2026-05-24")).toBe(true);
    expect(grid.cells.every((c) => c.band === "very-old")).toBe(true);

    const theirs = await caches.freshnessGrid(otherId, { ...view, res: 7 });
    expect(theirs.cells.reduce((n, c) => n + c.count, 0)).toBe(1);

    await expect(
      caches.freshnessGrid(ownerId, {
        west: 0,
        south: 40,
        east: 20,
        north: 60,
        res: 9,
      }),
    ).rejects.toThrow(RangeError);
  });
});
