// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// ADR-0058: caches a newer pocket query of their area leaves out are probably
// archived — deleted when nothing references them, else kept hidden. Real
// imports against PostGIS via Testcontainers.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Queue } from "bullmq";
import { sql } from "kysely";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { GpxRepository } from "../../src/gpx/gpx.repository.js";
import { GpxService } from "../../src/gpx/gpx.service.js";
import { GpxStorageService } from "../../src/gpx/gpx-storage.service.js";
import { SavedToursRepository } from "../../src/saved-tours/saved-tours.repository.js";
import { SavedToursService } from "../../src/saved-tours/saved-tours.service.js";
import { gpxReader, makeUser } from "./integration-helpers.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const BASE: [number, number] = [5.3, 52.1];
/** A 7×7 grid at ~70 m steps around BASE: everything within 1 km. */
const at = (i: number): [number, number] => [
  BASE[0] + (i % 7) * 0.001,
  BASE[1] + Math.floor(i / 7) * 0.0006,
];

// 40 refreshed neighbours: the stale ones below are 4 of 44, so each sees
// 40 of its 43 neighbours newer (93 %, over the 90 % bar).
const NEIGHBOURS = Array.from(
  { length: 40 },
  (_, i) => `GCPA${String(i).padStart(2, "0")}`,
);
const GONE = "GCPAX1"; // archived on geocaching.com, nothing references it
const IN_TOUR = "GCPAT1"; // archived, but a saved tour holds it
const IN_WALK = "GCPAW1"; // archived, but a walk visited it
const SOLVED = "GCPAS1"; // archived, with the user's solved coordinates

function gpx(
  exportedAt: string,
  codes: readonly string[],
  opts: { myFinds?: boolean } = {},
): string {
  const all = [...NEIGHBOURS, GONE, IN_TOUR, IN_WALK, SOLVED];
  const wpts = codes
    .map((code) => {
      const [lng, lat] = at(all.indexOf(code));
      return `
  <wpt lat="${lat}" lon="${lng}">
    <name>${code}</name>
    <groundspeak:cache id="${code}" available="True" archived="False">
      <groundspeak:name>${code} name</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1"
     version="1.0" creator="test">
  <name>${opts.myFinds ? "My Finds Pocket Query" : "Area PQ"}</name>
  <time>${exportedAt}</time>${wpts}
</gpx>`;
}

describe("probably archived caches (ADR-0058)", () => {
  let pg: PostgresFixture;
  let dir: string;
  let ownerId: string;
  let service: GpxService;
  let caches: CachesRepository;
  const queueStub = { add: vi.fn().mockResolvedValue(undefined) };

  const row = (code: string) =>
    pg.db
      .selectFrom("caches")
      .select(["id", "probably_archived_at"])
      .where("owner_id", "=", ownerId)
      .where("code", "=", code)
      .executeTakeFirst();
  const searched = async () =>
    (await caches.find({ ownerId, center: BASE, radiusM: 3000 })).map(
      (c) => c.code,
    );

  beforeAll(async () => {
    pg = await startPostgres();
    dir = await mkdtemp(join(tmpdir(), "gctp-probably-archived-"));
    caches = new CachesRepository(pg.db);
    service = new GpxService(
      new GpxRepository(pg.db),
      new GpxStorageService(dir),
      queueStub as unknown as Queue,
      gpxReader,
    );
  });

  beforeEach(async () => {
    ownerId = await makeUser(pg.db);
    // May: the whole area.
    await service.ingest(
      ownerId,
      "may.gpx",
      gpx("2026-05-25T08:00:00Z", [
        ...NEIGHBOURS,
        GONE,
        IN_TOUR,
        IN_WALK,
        SOLVED,
      ]),
    );
    const id = async (code: string) => Number((await row(code))!.id);
    const tourCache = await id(IN_TOUR);
    const walkCache = await id(IN_WALK);
    await pg.db
      .updateTable("caches")
      .set({ solved: true })
      .where("id", "=", String(await id(SOLVED)))
      .execute();
    const line = sql<string>`ST_GeomFromText('LINESTRING(5.3 52.1, 5.31 52.1)', 4326)`;
    const tour = await pg.db
      .insertInto("tours")
      .values({
        owner_id: ownerId,
        name: "Holds an archived cache",
        start_point: sql<string>`ST_SetSRID(ST_MakePoint(5.3, 52.1), 4326)::geography`,
        cache_ids: [String(tourCache)],
        total_meters: 100,
        total_seconds: 100,
        geom: sql<string>`${line}::geography`,
        score_breakdown: {},
        plan: {},
      } as never)
      .returning("id")
      .executeTakeFirstOrThrow();
    await pg.db
      .insertInto("activities")
      .values({
        owner_id: ownerId,
        tour_id: tour.id,
        started_at: new Date("2026-06-01T10:00:00Z"),
        ended_at: new Date("2026-06-01T11:00:00Z"),
        source: "gpx",
        points: [],
        geom: sql<string>`${line}::geography`,
        stats: { visits: [{ cacheId: walkCache, outcome: "skipped" }] },
      } as never)
      .execute();

    // December: a newer pocket query of the area no longer has them.
    await service.ingest(
      ownerId,
      "december.gpx",
      gpx("2026-12-18T08:00:00Z", NEIGHBOURS),
    );
  });

  afterAll(async () => {
    await stopPostgres(pg);
    await rm(dir, { recursive: true, force: true });
  });

  it("deletes a cache the newer pocket query of its area leaves out", async () => {
    expect(await row(GONE)).toBeUndefined();
    expect(await searched()).not.toContain(GONE);
  });

  it("keeps a referenced or solved one, marked and hidden from search", async () => {
    for (const code of [IN_TOUR, IN_WALK, SOLVED]) {
      expect((await row(code))?.probably_archived_at).toBeInstanceOf(Date);
      expect(await searched()).not.toContain(code);
    }
    expect(await searched()).toEqual(expect.arrayContaining(NEIGHBOURS));
    // Its tour lists it as unavailable, and needs an update (ADR-0056).
    const [tour] = await new SavedToursService(
      new SavedToursRepository(pg.db),
      caches,
    ).list(ownerId);
    expect(tour?.unavailableCaches).toEqual([
      { id: Number((await row(IN_TOUR))!.id), status: "probably-archived" },
    ]);
    expect(tour?.stillToFind).toBe(0);
  });

  /** January: the area again, now with the tour's cache back. */
  const january = () =>
    service.ingest(
      ownerId,
      "january.gpx",
      gpx("2027-01-05T08:00:00Z", [...NEIGHBOURS, IN_TOUR]),
    );

  it("a later import that has the cache again clears the mark", async () => {
    await january();
    expect((await row(IN_TOUR))?.probably_archived_at).toBeNull();
    expect(await searched()).toContain(IN_TOUR);
    // The others are still left out by the newest import.
    expect((await row(IN_WALK))?.probably_archived_at).toBeInstanceOf(Date);
  });

  it("a My Finds import judges nothing", async () => {
    await january();
    await service.ingest(
      ownerId,
      "myfinds.gpx",
      gpx("2027-02-01T08:00:00Z", NEIGHBOURS.slice(0, 1), { myFinds: true }),
    );
    expect((await row(IN_TOUR))?.probably_archived_at).toBeNull();
  });

  it("a newer pocket query covering only half an area marks nothing", async () => {
    // Elsewhere: 10 caches in a row, ~100 m apart. A newer PQ with a
    // different centre has only the west half: each east cache sees at most
    // 5 of 9 neighbours newer — a PQ edge, not archived caches.
    const row10 = Array.from({ length: 10 }, (_, i) => ({
      code: `GCPE${i}`,
      at: [5.5 + i * 0.0015, 52.2] as [number, number],
    }));
    const file = (when: string, part: typeof row10) =>
      `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1"
     version="1.0" creator="test">
  <name>Edge PQ</name>
  <time>${when}</time>${part
    .map(
      (c) => `
  <wpt lat="${c.at[1]}" lon="${c.at[0]}">
    <name>${c.code}</name>
    <groundspeak:cache id="${c.code}" available="True" archived="False">
      <groundspeak:name>${c.code}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
    )
    .join("")}
</gpx>`;
    await service.ingest(
      ownerId,
      "edge-may.gpx",
      file("2026-05-25T08:00:00Z", row10),
    );
    const res = await service.ingest(
      ownerId,
      "edge-dec.gpx",
      file("2026-12-18T08:00:00Z", row10.slice(0, 5)),
    );
    expect(res.stats.probablyArchived).toEqual({ marked: 0, removed: 0 });
    for (const c of row10.slice(5))
      expect((await row(c.code))?.probably_archived_at).toBeNull();
  });
});
