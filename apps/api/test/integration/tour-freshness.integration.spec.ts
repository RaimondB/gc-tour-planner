// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The freshness check (ADR-0053) after an import: an opened tour shows what the
// import changed, also when the file isn't the user's newest. `openTour` does
// what a browser does: it keeps the tour it has until the data version moves.
// Real imports on real PostGIS.

import type { Tours } from "@gctp/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { UsersRepository } from "../../src/auth/users.repository.js";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { FreshnessRepository } from "../../src/freshness/freshness.repository.js";
import type { GpxService } from "../../src/gpx/gpx.service.js";
import { SavedToursRepository } from "../../src/saved-tours/saved-tours.repository.js";
import { SavedToursService } from "../../src/saved-tours/saved-tours.service.js";
import { makeGpxService, makeUser } from "./integration-helpers.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const AT: [number, number] = [5.0, 52.0];
const IN_TOUR = "GCTF1";
const ELSEWHERE = "GCTF2";

const OLDEST = "2026-05-01T08:00:00Z";
const OLDER = "2026-05-03T08:00:00Z";
const NEWEST = "2026-05-05T08:00:00Z";

function gpx(
  code: string,
  time: string,
  opts: { archived?: boolean; disabled?: boolean; name?: string } = {},
): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1"
     version="1.0" creator="test">
  <name>${opts.name ?? "Pocket Query"}</name>
  <time>${time}</time>
  <wpt lat="${AT[1]}" lon="${AT[0]}">
    <name>${code}</name>
    <groundspeak:cache id="${code}" available="${opts.archived || opts.disabled ? "False" : "True"}" archived="${opts.archived ? "True" : "False"}">
      <groundspeak:name>${code}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>
</gpx>`;
}

function plan(ids: number[]): Tours.PlanResult {
  return {
    orderedCacheIds: ids,
    droppedCacheIds: [],
    droppedCaches: [],
    polyline: { type: "LineString", coordinates: [AT, [5.001, 52.0], AT] },
    totals: { meters: 1000, seconds: 900, visitMinutes: 10 },
    parking: {
      type: "user",
      point: { type: "Point", coordinates: AT },
      reason: "test",
      fallback: false,
    },
    scoreBreakdown: {},
    legs: [],
  };
}

describe("an opened tour after an import (ADR-0053)", () => {
  let pg: PostgresFixture;
  let gpxService: GpxService;
  let caches: CachesRepository;
  let users: UsersRepository;
  let tours: SavedToursService;
  let freshness: FreshnessRepository;
  let owner: string;
  let cacheId: number;
  let tourId: string;
  let kept: { version: string; tour: Tours.SavedTourDetail } | null;

  /** Open the tour as a browser does: same version, so the kept copy (304). */
  async function openTour(): Promise<Tours.SavedTourDetail> {
    const version = await freshness.version(owner);
    if (kept?.version !== version)
      kept = { version, tour: await tours.getById(owner, tourId) };
    return kept.tour;
  }

  beforeAll(async () => {
    pg = await startPostgres();
    gpxService = makeGpxService(pg.db);
    caches = new CachesRepository(pg.db);
    users = new UsersRepository(pg.db);
    tours = new SavedToursService(new SavedToursRepository(pg.db), caches);
    freshness = new FreshnessRepository(pg.db);
  }, 120_000);

  afterAll(async () => {
    await stopPostgres(pg);
  });

  beforeEach(async () => {
    owner = await makeUser(pg.db);
    kept = null;
    await gpxService.ingest(owner, "first.gpx", gpx(IN_TOUR, OLDEST));
    await gpxService.ingest(owner, "newest.gpx", gpx(ELSEWHERE, NEWEST));
    const row = await pg.db
      .selectFrom("caches")
      .select("id")
      .where("owner_id", "=", owner)
      .where("code", "=", IN_TOUR)
      .executeTakeFirstOrThrow();
    cacheId = Number(row.id);
    tourId = (await tours.save(owner, { name: "Loop", plan: plan([cacheId]) }))
      .id;
  });

  it.each(["archived", "disabled"] as const)(
    "shows a cache as %s when a file older than the newest import says so",
    async (status) => {
      expect((await openTour()).unavailableCaches).toEqual([]);

      const res = await gpxService.ingest(
        owner,
        "older.gpx",
        gpx(IN_TOUR, OLDER, { [status]: true }),
      );
      expect(res.stats.updated).toBe(1);

      expect((await openTour()).unavailableCaches).toEqual([
        { id: cacheId, status },
      ]);
    },
  );

  it("shows a cache as available again when such a file says so", async () => {
    await gpxService.ingest(
      owner,
      "archived.gpx",
      gpx(IN_TOUR, OLDER, { archived: true }),
    );
    expect((await openTour()).unavailableCaches).toEqual([
      { id: cacheId, status: "archived" },
    ]);

    await gpxService.ingest(
      owner,
      "back.gpx",
      gpx(IN_TOUR, "2026-05-04T08:00:00Z"),
    );

    expect((await openTour()).unavailableCaches).toEqual([]);
  });

  // Neither writes the cache itself, only the find's source: the My Finds file
  // is older than the stored cache, and an Adventure Lab completion never does.
  it.each([
    [
      "a My Finds import",
      async () => {
        const res = await gpxService.ingest(
          owner,
          "finds.gpx",
          gpx(IN_TOUR, "2026-04-01T08:00:00Z", { name: "My Finds" }),
        );
        expect(res).toMatchObject({ myFinds: true, cachesUpserted: 0 });
      },
    ],
    [
      "an Adventure Lab completion",
      async () => {
        await caches.markFoundByCodes(owner, [IN_TOUR]);
      },
    ],
  ])(
    "counts a cache marked by hand as found once %s makes it official",
    async (_what, makeOfficial) => {
      await users.setFoundSource(owner, "official");
      await caches.markFound(owner, cacheId);
      expect(await openTour()).toMatchObject({ foundCount: 0, stillToFind: 1 });

      await makeOfficial();

      expect(await openTour()).toMatchObject({ foundCount: 1, stillToFind: 0 });
    },
  );

  it("keeps the version when an import brings nothing new", async () => {
    const before = await freshness.version(owner);

    const same = await gpxService.ingest(
      owner,
      "again.gpx",
      gpx(ELSEWHERE, NEWEST),
    );
    expect(same.duplicate).toBe(true);
    expect(await freshness.version(owner)).toBe(before);

    const stale = await gpxService.ingest(
      owner,
      "stale.gpx",
      gpx(IN_TOUR, "2026-04-01T08:00:00Z", { archived: true }),
    );
    expect(stale).toMatchObject({ duplicate: false, cachesUpserted: 0 });
    expect(await freshness.version(owner)).toBe(before);
  });
});
