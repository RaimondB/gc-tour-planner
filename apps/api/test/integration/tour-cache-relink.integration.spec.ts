// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Reported on UAT: a saved tour showed 15 Adventure Lab stages as "Other",
// "D … / T …" and an endless "Loading details…". The stages still existed —
// re-imported under Lab2Gpx's current code scheme ("LC13WG1" instead of
// "LC13WG-1") — but the FR-I17 dedup deleted the old rows and left the tour
// pointing at ids that no longer resolve. The dedup must repoint every
// reference (tours, walks, finds) to the row it keeps, and tours orphaned
// before that fix are repaired by code. Real PostGIS, no mocks.

import { sql } from "kysely";
import type { Tours } from "@gctp/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { SavedToursRepository } from "../../src/saved-tours/saved-tours.repository.js";
import { SavedToursService } from "../../src/saved-tours/saved-tours.service.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const PARK: [number, number] = [5.81, 51.97];

function plan(ids: number[]): Tours.PlanResult {
  const stops = [0, ...ids, 0];
  return {
    orderedCacheIds: ids,
    droppedCacheIds: [],
    droppedCaches: [],
    polyline: {
      type: "LineString",
      coordinates: [PARK, [PARK[0] + 0.001, PARK[1]], PARK],
    },
    totals: { meters: 1000, seconds: 900, visitMinutes: 10 },
    parking: {
      type: "user",
      point: { type: "Point", coordinates: PARK },
      reason: "test",
      fallback: false,
    },
    scoreBreakdown: {},
    legs: stops.slice(1).map((to, i) => ({
      index: i,
      fromCacheId: stops[i]!,
      toCacheId: to,
      meters: 100,
      seconds: 90,
      geometry: { type: "LineString", coordinates: [PARK, PARK] },
      alternatives: [
        {
          meters: 100,
          seconds: 90,
          geometry: { type: "LineString", coordinates: [PARK, PARK] },
        },
      ],
      selectedAlternativeIndex: 0,
    })),
  } as Tours.PlanResult;
}

describe("saved tours keep their caches when a cache row is replaced", () => {
  let pg: PostgresFixture;
  let caches: CachesRepository;
  let tours: SavedToursService;
  let owner: string;

  async function cache(
    code: string,
    opts: { type?: string; adventureId?: string | null; seq?: number } = {},
  ): Promise<number> {
    const row = await pg.db
      .insertInto("caches")
      .values({
        owner_id: owner,
        source: "gpx",
        source_id: code,
        code,
        type: opts.type ?? "Adventure Lab",
        name: `${code} name`,
        location: sql<string>`ST_SetSRID(ST_MakePoint(${PARK[0]}, ${PARK[1]}), 4326)::geography`,
        published_location: sql<string>`ST_SetSRID(ST_MakePoint(${PARK[0]}, ${PARK[1]}), 4326)::geography`,
        adventure_id: opts.adventureId ?? null,
        stage_sequence: opts.seq ?? null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return Number(row.id);
  }

  async function stored(id: string) {
    return pg.db
      .selectFrom("tours")
      .select(["cache_ids", "plan"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow() as unknown as Promise<{
      cache_ids: string[];
      plan: Tours.StoredPlan;
    }>;
  }

  beforeAll(async () => {
    pg = await startPostgres();
    caches = new CachesRepository(pg.db);
    tours = new SavedToursService(new SavedToursRepository(pg.db), caches);
    const u = await pg.db
      .insertInto("users")
      .values({ email: "relink@gctp.local", display_name: "Relink" })
      .returning("id")
      .executeTakeFirstOrThrow();
    owner = u.id;
  }, 120_000);

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("the Adventure Lab dedup repoints tours, walks and finds to the stage it keeps", async () => {
    const trad = await cache("GCRL1", { type: "Traditional" });
    const old = await cache("LCRL-1", { adventureId: "ADV-RL", seq: 1 });
    const saved = await tours.save(owner, {
      name: "Lab loop",
      plan: plan([trad, old]),
    });
    await pg.db
      .insertInto("cache_finds")
      .values({ cache_id: old, user_id: owner, source: "user" })
      .execute();
    // Lab2Gpx's current scheme re-imports the same stage under a new code.
    const kept = await cache("LCRL1", { adventureId: "ADV-RL", seq: 1 });
    await pg.db
      .insertInto("activities")
      .values({
        owner_id: owner,
        tour_id: saved.id,
        started_at: new Date("2030-06-01T09:00:00Z"),
        ended_at: new Date("2030-06-01T10:00:00Z"),
        source: "gpx",
        name: "walk",
        points: JSON.stringify([]),
        geom: sql<string>`ST_GeogFromText('LINESTRING(5.81 51.97, 5.811 51.97)')`,
        stats: JSON.stringify({
          visits: [{ cacheId: old, outcome: "found", passed: false }],
        }),
      } as never)
      .execute();

    expect(await caches.dedupAdventureStages(owner)).toBe(1);

    const t = await stored(saved.id);
    expect(t.cache_ids.map(Number)).toEqual([trad, kept]);
    expect(t.plan.orderedCacheIds).toEqual([trad, kept]);
    expect(t.plan.legs.map((l) => [l.fromCacheId, l.toCacheId])).toEqual([
      [0, trad],
      [trad, kept],
      [kept, 0],
    ]);
    expect(t.plan.caches.find((c) => c.id === kept)).toMatchObject({
      code: "LCRL1",
      type: "Adventure Lab",
    });
    expect(t.plan.caches.some((c) => c.id === old)).toBe(false);

    const walk = await pg.db
      .selectFrom("activities")
      .select("stats")
      .where("tour_id", "=", saved.id)
      .executeTakeFirstOrThrow();
    expect(
      (walk.stats as { visits: { cacheId: number }[] }).visits[0]!.cacheId,
    ).toBe(kept);

    const finds = await pg.db
      .selectFrom("cache_finds")
      .select("cache_id")
      .where("user_id", "=", owner)
      .execute();
    expect(finds.map((f) => Number(f.cache_id))).toEqual([kept]);
  });

  it("repairs a tour whose stage row is already gone, matching the stage code", async () => {
    const old = await cache("LCRM-2", { type: "Other" });
    const saved = await tours.save(owner, {
      name: "Orphaned",
      plan: plan([old]),
    });
    // Deleted before the dedup repointed anything (how UAT got here).
    await pg.db.deleteFrom("caches").where("id", "=", old).execute();
    const now = await cache("LCRM2", { adventureId: "ADV-RM", seq: 2 });
    // An unrelated orphan with no match stays as it is.
    const gone = await cache("GCRMGONE", { type: "Traditional" });
    const other = await tours.save(owner, { name: "Gone", plan: plan([gone]) });
    await pg.db.deleteFrom("caches").where("id", "=", gone).execute();

    const res = await sql<{
      n: number;
    }>`SELECT relink_orphaned_tour_caches(${owner}::uuid) AS n`.execute(pg.db);
    expect(Number(res.rows[0]!.n)).toBe(1);

    const t = await stored(saved.id);
    expect(t.plan.orderedCacheIds).toEqual([now]);
    expect(t.plan.caches[0]).toMatchObject({ id: now, code: "LCRM2" });
    expect((await stored(other.id)).plan.orderedCacheIds).toEqual([gone]);
  });

  it("reports a tour's archived, missing and disabled caches on list, detail and footprints", async () => {
    const ok = await cache("GCST1", { type: "Traditional" });
    const archived = await cache("GCST2", { type: "Traditional" });
    const disabled = await cache("GCST3", { type: "Traditional" });
    const missing = await cache("GCST4", { type: "Traditional" });
    const saved = await tours.save(owner, {
      name: "Status",
      plan: plan([ok, archived, disabled, missing]),
    });
    expect(saved.unavailableCaches).toEqual([]);
    await pg.db
      .updateTable("caches")
      .set({ archived: true })
      .where("id", "=", archived)
      .execute();
    await pg.db
      .updateTable("caches")
      .set({ disabled: true })
      .where("id", "=", disabled)
      .execute();
    await pg.db.deleteFrom("caches").where("id", "=", missing).execute();

    const expected = [
      { id: archived, status: "archived" },
      { id: disabled, status: "disabled" },
      { id: missing, status: "missing" },
    ];
    const listed = (await tours.list(owner)).find((t) => t.id === saved.id);
    expect(listed?.unavailableCaches).toEqual(expected);
    expect((await tours.getById(owner, saved.id)).unavailableCaches).toEqual(
      expected,
    );
    const print = (await tours.footprints(owner)).find(
      (t) => t.id === saved.id,
    );
    expect(print?.unavailableCaches).toEqual(expected);
  });
});
