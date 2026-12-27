// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The rules about a cache that more than one read or write follows: what a
// moved cache loses, which find wins (ADR-0057), how current its data is
// (FR-I22), and what reading a cache returns. Every way in gives the same
// result. Real PostGIS.

import { createDb, type Database } from "@gctp/db";
import { type Kysely, sql } from "kysely";
import type { Caches } from "@gctp/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivitiesRepository } from "../../src/activities/activities.repository.js";
import { CacheLanduseRepository } from "../../src/caches/cache-landuse.repository.js";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { FreshnessRepository } from "../../src/freshness/freshness.repository.js";
import { GpxRepository } from "../../src/gpx/gpx.repository.js";
import type { GpxService } from "../../src/gpx/gpx.service.js";
import { makeGpxService, makeUser } from "./integration-helpers.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

type LngLat = [number, number];

interface FileCache {
  code: string;
  at: LngLat;
}

function gpx(time: string, caches: readonly FileCache[]): string {
  const wpts = caches.map(
    ({ code, at }) => `
  <wpt lat="${at[1]}" lon="${at[0]}">
    <name>${code}</name>
    <groundspeak:cache id="${code}" available="True" archived="False">
      <groundspeak:name>${code}</groundspeak:name>
      <groundspeak:type>Unknown Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1"
     version="1.0" creator="test">
  <time>${time}</time>${wpts.join("")}
</gpx>`;
}

const point = ([lng, lat]: LngLat) =>
  sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`;

describe("the rules about a cache", () => {
  let pg: PostgresFixture;
  let gpxService: GpxService;
  let gpxRepo: GpxRepository;
  let caches: CachesRepository;
  let owner: string;
  let other: string;

  beforeAll(async () => {
    pg = await startPostgres();
    gpxService = makeGpxService(pg.db);
    gpxRepo = new GpxRepository(pg.db);
    caches = new CachesRepository(pg.db);
    // Holds every place that the moved-cache tests use.
    await pg.db
      .insertInto("landuse_polygons")
      .values({
        osm_id: 1,
        osm_type: "w",
        kind: "forest",
        geom: sql<string>`ST_Multi(ST_MakeEnvelope(4.9, 51.9, 5.3, 52.3, 4326))`,
      })
      .execute();
  });

  afterAll(async () => {
    await stopPostgres(pg);
  });

  beforeEach(async () => {
    owner = await makeUser(pg.db);
    other = await makeUser(pg.db);
  });

  async function idsByCode(ownerId: string): Promise<Record<string, number>> {
    const rows = await pg.db
      .selectFrom("caches")
      .select(["id", "code"])
      .where("owner_id", "=", ownerId)
      .execute();
    return Object.fromEntries(rows.map((r) => [r.code, Number(r.id)]));
  }

  describe("a cache that moves", () => {
    const POSTED: Record<string, LngLat> = {
      GCMV1: [5.0, 52.0],
      GCMV2: [5.001, 52.0],
      GCMV3: [5.002, 52.0],
      GCMV4: [5.003, 52.0],
    };
    const CODES = Object.keys(POSTED);
    const FAR: LngLat = [5.2, 52.2];
    /** From and to, in both directions. */
    const LEGS: [string, string][] = [
      ["GCMV1", "GCMV2"],
      ["GCMV2", "GCMV1"],
      ["GCMV3", "GCMV1"],
      ["GCMV2", "GCMV3"],
      ["GCMV3", "GCMV4"],
      ["GCMV4", "GCMV3"],
    ];

    const listed = (...codes: string[]): FileCache[] =>
      codes.map((code) => ({ code, at: POSTED[code]! }));

    /** The owner's caches, with everything worked out from where they are. */
    async function start(solved: boolean): Promise<Record<string, number>> {
      await gpxService.ingest(
        owner,
        "posted.gpx",
        gpx("2026-05-01T08:00:00Z", listed(...CODES)),
      );
      if (solved)
        await gpxService.ingest(
          owner,
          "solved.gpx",
          gpx("2026-05-02T08:00:00Z", [{ code: "GCMV1", at: [5.1, 52.1] }]),
          { solvedCoordinates: true },
        );
      const ids = await idsByCode(owner);
      await pg.db
        .insertInto("route_legs")
        .values(
          LEGS.map(([from, to]) => ({
            from_cache_id: ids[from]!,
            to_cache_id: ids[to]!,
            profile: "foot",
            meters: 120,
            seconds: 90,
            source: "table",
            osrm_version: "test",
          })),
        )
        .execute();
      await new CacheLanduseRepository(pg.db).populateForBbox(
        4.9,
        51.9,
        5.3,
        52.3,
      );
      return ids;
    }

    /** What is stored that was worked out from where the caches are. */
    async function workedOut(ids: Record<string, number>) {
      const codeOf = new Map(Object.entries(ids).map(([c, id]) => [id, c]));
      const all = Object.values(ids);
      const legs = await pg.db
        .selectFrom("route_legs")
        .select(["from_cache_id", "to_cache_id"])
        .where("from_cache_id", "in", all)
        .execute();
      const landuse = await pg.db
        .selectFrom("cache_landuse")
        .select(["cache_id", "kind"])
        .where("cache_id", "in", all)
        .execute();
      const stamps = await pg.db
        .selectFrom("caches")
        .select(["code", "landuse_scanned_at"])
        .where("owner_id", "=", owner)
        .execute();
      return {
        legs: legs
          .map(
            (l) =>
              `${codeOf.get(Number(l.from_cache_id))}>${codeOf.get(Number(l.to_cache_id))}`,
          )
          .sort(),
        landuse: landuse
          .map((l) => `${codeOf.get(Number(l.cache_id))}:${l.kind}`)
          .sort(),
        stamps: Object.fromEntries(
          stamps.map((s) => [s.code, s.landuse_scanned_at]),
        ),
      };
    }

    it.each([
      {
        what: "an import of solved coordinates",
        solved: false,
        moved: ["GCMV1"],
        move: () =>
          gpxService.ingest(
            owner,
            "new.gpx",
            gpx("2026-05-03T08:00:00Z", [{ code: "GCMV1", at: FAR }]),
            { solvedCoordinates: true },
          ),
      },
      {
        what: "an import with other posted coordinates",
        solved: false,
        moved: ["GCMV1", "GCMV2"],
        move: () =>
          gpxService.ingest(
            owner,
            "new.gpx",
            gpx("2026-05-03T08:00:00Z", [
              { code: "GCMV1", at: FAR },
              { code: "GCMV2", at: FAR },
              ...listed("GCMV3", "GCMV4"),
            ]),
          ),
      },
      {
        what: "removing the solved coordinates",
        solved: true,
        moved: ["GCMV1"],
        move: async (ids: Record<string, number>) => {
          expect(await caches.clearSolved(owner, ids.GCMV1!)).toBe(true);
        },
      },
    ])(
      "loses its walking legs, landuse and landuse stamp after $what",
      async ({ solved, moved, move }) => {
        const ids = await start(solved);
        const before = await workedOut(ids);
        expect(before.legs).toHaveLength(LEGS.length);
        expect(before.landuse).toEqual(CODES.map((c) => `${c}:forest`));
        expect(Object.values(before.stamps)).not.toContain(null);

        await move(ids);

        const stays = (code: string) => !moved.includes(code);
        expect(await workedOut(ids)).toEqual({
          legs: LEGS.filter(([from, to]) => stays(from) && stays(to))
            .map(([from, to]) => `${from}>${to}`)
            .sort(),
          landuse: CODES.filter(stays).map((c) => `${c}:forest`),
          stamps: Object.fromEntries(
            CODES.map((c) => [c, stays(c) ? before.stamps[c] : null]),
          ),
        });
      },
    );

    it.each([
      {
        what: "an import with the same posted coordinates",
        solved: false,
        act: () =>
          gpxService.ingest(
            owner,
            "new.gpx",
            gpx("2026-05-03T08:00:00Z", listed(...CODES)),
          ),
      },
      {
        what: "an import of solved coordinates that are the posted ones",
        solved: false,
        act: () =>
          gpxService.ingest(
            owner,
            "new.gpx",
            gpx("2026-05-03T08:00:00Z", listed("GCMV1")),
            { solvedCoordinates: true },
          ),
      },
      {
        what: "an import with other posted coordinates for a solved cache",
        solved: true,
        act: () =>
          gpxService.ingest(
            owner,
            "new.gpx",
            gpx("2026-05-03T08:00:00Z", [{ code: "GCMV1", at: FAR }]),
          ),
      },
      {
        what: "removing solved coordinates it doesn't have",
        solved: false,
        act: async (ids: Record<string, number>) => {
          expect(await caches.clearSolved(owner, ids.GCMV1!)).toBe(false);
        },
      },
      {
        what: "another user trying to remove its solved coordinates",
        solved: true,
        act: async (ids: Record<string, number>) => {
          expect(await caches.clearSolved(other, ids.GCMV1!)).toBe(false);
        },
      },
    ])("keeps them all when it stays: $what", async ({ solved, act }) => {
      const ids = await start(solved);
      const before = await workedOut(ids);

      await act(ids);

      expect(await workedOut(ids)).toEqual(before);
    });
  });

  describe("finds (ADR-0057)", () => {
    const LONG_AGO = new Date("2026-01-02T10:00:00Z");
    const CODES = ["GCFD1", "GCFD2"];
    let ids: Record<string, number>;
    let otherIds: Record<string, number>;

    async function addCaches(ownerId: string) {
      await pg.db
        .insertInto("caches")
        .values(
          CODES.map((code) => ({
            owner_id: ownerId,
            source: "gpx",
            source_id: code,
            code,
            type: "Traditional",
            name: code,
            location: point([5.6, 52.1]),
          })),
        )
        .execute();
      return idsByCode(ownerId);
    }

    async function found(userId: string, cacheId: number, source: string) {
      await pg.db
        .insertInto("cache_finds")
        .values({
          cache_id: cacheId,
          user_id: userId,
          source,
          found_at: LONG_AGO,
        })
        .execute();
    }

    async function findsOf(userId: string) {
      const rows = await pg.db
        .selectFrom("cache_finds")
        .select(["cache_id", "source", "found_at"])
        .where("user_id", "=", userId)
        .orderBy("cache_id")
        .execute();
      return rows.map((r) => ({ ...r, cache_id: Number(r.cache_id) }));
    }

    beforeEach(async () => {
      ids = await addCaches(owner);
      otherIds = await addCaches(other);
    });

    const OFFICIAL = [
      {
        route: "a My Finds import",
        source: "gpx-finds-import",
        otherOfficial: "adventure-lab",
        record: (codes: string[]) =>
          gpxRepo.recordFinds(
            owner,
            codes.map((c) => ids[c]!),
            "gpx-finds-import",
          ),
      },
      {
        route: "an Adventure Lab completion",
        source: "adventure-lab",
        otherOfficial: "gpx-finds-import",
        record: (codes: string[]) => caches.markFoundByCodes(owner, codes),
      },
    ];

    it.each(OFFICIAL)(
      "$route takes over a manual find, and counts only the new one",
      async ({ source, record }) => {
        await found(owner, ids.GCFD1!, "manual");

        expect(await record(CODES)).toBe(1);

        expect(await findsOf(owner)).toEqual([
          { cache_id: ids.GCFD1, source, found_at: LONG_AGO },
          { cache_id: ids.GCFD2, source, found_at: expect.any(Date) },
        ]);
        expect(await record(CODES)).toBe(0);
      },
    );

    it.each(OFFICIAL)(
      "$route leaves another official find as it is",
      async ({ otherOfficial, record }) => {
        await found(owner, ids.GCFD1!, otherOfficial);

        expect(await record(["GCFD1"])).toBe(0);

        expect(await findsOf(owner)).toEqual([
          { cache_id: ids.GCFD1, source: otherOfficial, found_at: LONG_AGO },
        ]);
      },
    );

    it.each(OFFICIAL)(
      "$route leaves another user's finds as they are",
      async ({ record }) => {
        await found(other, otherIds.GCFD1!, "manual");
        // Also when it is a find of the very same cache.
        await found(other, ids.GCFD1!, "manual");
        const before = await findsOf(other);

        expect(await record(["GCFD1"])).toBe(1);

        expect(await findsOf(other)).toEqual(before);
      },
    );

    it.each([
      {
        route: "marking one by hand",
        mark: async () => Number(await caches.markFound(owner, ids.GCFD1!)),
      },
      {
        route: "recording a batch as manual",
        mark: () => gpxRepo.recordFinds(owner, [ids.GCFD1!], "manual"),
      },
    ])(
      "$route adds a find, but never changes one that is there",
      async ({ mark }) => {
        expect(await mark()).toBe(1);
        expect(await findsOf(owner)).toEqual([
          {
            cache_id: ids.GCFD1,
            source: "manual",
            found_at: expect.any(Date),
          },
        ]);

        for (const source of ["manual", "gpx-finds-import", "adventure-lab"]) {
          await pg.db
            .deleteFrom("cache_finds")
            .where("user_id", "=", owner)
            .execute();
          await found(owner, ids.GCFD1!, source);
          expect(await mark()).toBe(0);
          expect(await findsOf(owner)).toEqual([
            { cache_id: ids.GCFD1, source, found_at: LONG_AGO },
          ]);
        }
      },
    );

    it("a code marks only the user's own cache", async () => {
      await pg.db.deleteFrom("caches").where("id", "=", ids.GCFD1!).execute();

      expect(await caches.markFoundByCodes(owner, ["GCFD1"])).toBe(0);

      expect(await findsOf(owner)).toEqual([]);
    });
  });

  describe("how current a cache's data is (FR-I22)", () => {
    // Close to midnight, so that another time zone gives another day.
    const EXPORTED = new Date("2026-05-24T23:30:00Z");
    const LAST_SEEN = new Date("2026-06-10T23:30:00Z");
    const AT: LngLat = [6.0, 52.0];
    /** The same database, for a connection that isn't in UTC. */
    let elsewhere: Kysely<Database>;

    beforeAll(() => {
      const url = new URL(pg.url);
      url.searchParams.set("options", "-c timezone=Pacific/Auckland");
      elsewhere = createDb({ url: url.toString(), poolMax: 2 });
    });

    afterAll(async () => {
      await elsewhere.destroy();
    });

    async function addCache(exportedAt: Date | null): Promise<number> {
      const row = await pg.db
        .insertInto("caches")
        .values({
          owner_id: owner,
          source: "gpx",
          source_id: "GCDT1",
          code: "GCDT1",
          type: "Traditional",
          name: "GCDT1",
          location: point(AT),
          source_exported_at: exportedAt,
          last_seen_at: LAST_SEEN,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return Number(row.id);
    }

    it.each([
      { what: "its export time", exportedAt: EXPORTED, expected: EXPORTED },
      {
        what: "when an import last had it, without an export time",
        exportedAt: null,
        expected: LAST_SEEN,
      },
    ])("every read says $what", async ({ exportedAt, expected }) => {
      const id = await addCache(exportedAt);
      const day = expected.toISOString().slice(0, 10);
      const repo = new CachesRepository(elsewhere);
      const activities = new ActivitiesRepository(elsewhere);

      const listed = await repo.find({
        ownerId: owner,
        center: AT,
        radiusM: 100,
      });
      expect(listed.map((c) => c.dataDate)).toEqual([day]);
      const byId = await repo.findByIds(owner, [id]);
      expect(byId.map((c) => c.dataDate)).toEqual([day]);
      const points = await repo.freshnessPoints(owner, {
        west: 5.99,
        south: 51.99,
        east: 6.01,
        north: 52.01,
      });
      expect(points.map((p) => p.dataDate)).toEqual([day]);

      const near = await activities.cachesNear(
        owner,
        {
          type: "LineString",
          coordinates: [AT, [AT[0] + 0.001, AT[1]]],
        },
        100,
      );
      expect(near.map((c) => c.data_at)).toEqual([expected]);
      const states = await activities.cacheStates(owner, [id]);
      expect(states.map((c) => c.data_at)).toEqual([expected]);
    });

    it("the data version follows the export time on its own (ADR-0053)", async () => {
      const id = await addCache(EXPORTED);
      const freshness = new FreshnessRepository(pg.db);
      const before = await freshness.version(owner);

      await pg.db
        .updateTable("caches")
        .set({ source_exported_at: new Date("2026-05-25T08:00:00Z") })
        .where("id", "=", id)
        .execute();

      expect(await freshness.version(owner)).not.toBe(before);
    });
  });

  describe("reading a cache", () => {
    const AT: LngLat = [6.5, 52.5];
    const POSTED: LngLat = [6.4, 52.4];

    /** A cache that has a value for everything a read returns. */
    async function addFullCache(ownerId: string): Promise<number> {
      const row = await pg.db
        .insertInto("caches")
        .values({
          owner_id: ownerId,
          source: "gpx",
          source_id: "LCRD1",
          code: "LCRD1",
          type: "Adventure Lab",
          name: "Everything",
          location: point(AT),
          published_location: point(POSTED),
          solved: true,
          difficulty: 1.5,
          terrain: 4,
          size: "Small",
          source_exported_at: new Date("2026-05-24T08:00:00Z"),
          description_hints: ["fishingRod", "magnet"],
          adventure_id: "adventure-1",
          stage_sequence: 2,
          stage_total: 5,
          adventure_sequential: true,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const id = Number(row.id);
      await pg.db
        .insertInto("cache_attributes")
        .values([
          { cache_id: id, attr_id: 40, positive: true },
          { cache_id: id, attr_id: 6, positive: true },
          { cache_id: id, attr_id: 24, positive: false },
        ])
        .execute();
      await pg.db
        .insertInto("additional_waypoints")
        .values(
          (
            [
              ["parking", [6.51, 52.51]],
              ["stages", [6.52, 52.52]],
              ["stages", [6.53, 52.53]],
              ["stages", [6.54, 52.54]],
              ["reference", [6.55, 52.55]],
            ] as [string, LngLat][]
          ).map(([type, at]) => ({
            cache_id: id,
            type,
            location: point(at),
            note: null,
          })),
        )
        .execute();
      return id;
    }

    const full = (id: number): Caches.CacheDTO => ({
      id,
      source: "gpx",
      sourceId: "LCRD1",
      code: "LCRD1",
      type: "Adventure Lab",
      name: "Everything",
      location: { type: "Point", coordinates: AT },
      difficulty: 1.5,
      terrain: 4,
      size: "Small",
      archived: false,
      disabled: false,
      solved: true,
      postedLocation: { type: "Point", coordinates: POSTED },
      attributeIds: [6, 40],
      parkingPoints: [[6.51, 52.51]],
      foundByMe: true,
      findSource: null,
      stageCount: 3,
      descriptionHints: ["fishingRod", "magnet"],
      adventureId: "adventure-1",
      stageSequence: 2,
      stageTotal: 5,
      adventureSequential: true,
      dataDate: "2026-05-24",
    });

    const near = (ownerId: string) =>
      caches.find({ ownerId, center: AT, radiusM: 500 });

    it("in an area and by id gives the same, but only by id says where a find comes from", async () => {
      const id = await addFullCache(owner);
      await caches.markFoundByCodes(owner, ["LCRD1"]);

      expect(await near(owner)).toEqual([full(id)]);
      expect(await caches.findByIds(owner, [id])).toEqual([
        { ...full(id), findSource: "adventure-lab" },
      ]);
    });

    it("gives empty values for what a cache doesn't have", async () => {
      const row = await pg.db
        .insertInto("caches")
        .values({
          owner_id: owner,
          source: "gpx",
          source_id: "GCRD2",
          code: "GCRD2",
          type: "Traditional",
          name: "Nothing",
          location: point(AT),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const id = Number(row.id);

      const area = await near(owner);
      expect(area).toMatchObject([
        {
          id,
          difficulty: null,
          terrain: null,
          size: null,
          solved: false,
          postedLocation: null,
          attributeIds: [],
          parkingPoints: [],
          foundByMe: false,
          findSource: null,
          stageCount: 0,
          descriptionHints: [],
          adventureId: null,
          stageSequence: null,
          stageTotal: null,
          adventureSequential: null,
        },
      ]);
      expect(await caches.findByIds(owner, [id])).toEqual(area);
    });

    it("gives no source for a find whose source it doesn't know", async () => {
      const id = await addFullCache(owner);
      await pg.db
        .insertInto("cache_finds")
        .values({ cache_id: id, user_id: owner, source: "something-else" })
        .execute();

      expect(await caches.findByIds(owner, [id])).toMatchObject([
        { id, foundByMe: true, findSource: null },
      ]);
    });

    it("never returns another user's cache", async () => {
      const mine = await addFullCache(owner);
      const theirs = await addFullCache(other);

      expect((await near(owner)).map((c) => c.id)).toEqual([mine]);
      expect(
        (await caches.findByIds(owner, [mine, theirs])).map((c) => c.id),
      ).toEqual([mine]);
    });
  });
});
