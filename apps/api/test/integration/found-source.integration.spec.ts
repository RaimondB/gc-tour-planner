// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Which finds count as found (ADR-0057): 'gctp' counts every find, 'official'
// only geocaching.com finds and Adventure Lab completion. One choice drives
// the map's found flag and the tours' still-to-find counts, and an official
// find takes over one marked in GCTP so it still counts. Real PostGIS.

import { sql } from "kysely";
import type { Tours } from "@gctp/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UsersRepository } from "../../src/auth/users.repository.js";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { GpxRepository } from "../../src/gpx/gpx.repository.js";
import { SavedToursRepository } from "../../src/tours/saved-tours.repository.js";
import { SavedToursService } from "../../src/tours/saved-tours.service.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const AT: [number, number] = [5.6, 52.1];

function plan(ids: number[]): Tours.PlanResult {
  return {
    orderedCacheIds: ids,
    droppedCacheIds: [],
    polyline: { type: "LineString", coordinates: [AT, [5.601, 52.1], AT] },
    totals: { meters: 1000, seconds: 900, visitMinutes: 10 },
    parking: {
      type: "user",
      point: { type: "Point", coordinates: AT },
      reason: "test",
      fallback: false,
    },
    scoreBreakdown: {},
    legs: [],
  } as unknown as Tours.PlanResult;
}

describe("found source (ADR-0057)", () => {
  let pg: PostgresFixture;
  let caches: CachesRepository;
  let gpx: GpxRepository;
  let users: UsersRepository;
  let tours: SavedToursService;
  let owner: string;
  const ids: Record<string, number> = {};

  async function cache(code: string, type = "Traditional"): Promise<number> {
    const row = await pg.db
      .insertInto("caches")
      .values({
        owner_id: owner,
        source: "gpx",
        source_id: code,
        code,
        type,
        name: code,
        location: sql<string>`ST_SetSRID(ST_MakePoint(${AT[0]}, ${AT[1]}), 4326)::geography`,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return Number(row.id);
  }

  async function foundOnMap(): Promise<string[]> {
    const list = await caches.find({
      ownerId: owner,
      center: AT,
      radiusM: 500,
    });
    return list
      .filter((c) => c.foundByMe)
      .map((c) => c.code)
      .sort();
  }

  beforeAll(async () => {
    pg = await startPostgres();
    caches = new CachesRepository(pg.db);
    gpx = new GpxRepository(pg.db);
    users = new UsersRepository(pg.db);
    tours = new SavedToursService(new SavedToursRepository(pg.db), caches);
    const u = await users.create({
      email: "found-source@gctp.local",
      displayName: "F",
      passwordHash: null,
    });
    owner = u!.id;
    for (const code of ["GCFS1", "GCFS2", "GCFS3", "GCFS4"])
      ids[code] = await cache(code);
    ids.LCFS1 = await cache("LCFS1", "Adventure Lab");
    await caches.markFound(owner, ids.GCFS1!); // marked in GCTP
    await gpx.recordFinds(owner, [ids.GCFS2!], "gpx-finds-import");
    await caches.markFoundByCodes(owner, ["LCFS1"]); // Lab2Gpx completion
  }, 120_000);

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("counts finds marked in GCTP by default, and only official ones when chosen", async () => {
    expect((await users.findById(owner))!.foundSource).toBe("gctp");
    expect(await foundOnMap()).toEqual(["GCFS1", "GCFS2", "LCFS1"]);

    await users.setFoundSource(owner, "official");
    expect(await foundOnMap()).toEqual(["GCFS2", "LCFS1"]);
    await users.setFoundSource(owner, "gctp");
  });

  it("an official find takes over a find marked in GCTP", async () => {
    await caches.markFound(owner, ids.GCFS3!);
    expect(await gpx.recordFinds(owner, [ids.GCFS3!], "gpx-finds-import")).toBe(
      0,
    );
    const row = await pg.db
      .selectFrom("cache_finds")
      .select("source")
      .where("cache_id", "=", ids.GCFS3!)
      .executeTakeFirstOrThrow();
    expect(row.source).toBe("gpx-finds-import");
    await users.setFoundSource(owner, "official");
    expect(await foundOnMap()).toContain("GCFS3");
    await users.setFoundSource(owner, "gctp");
  });

  it("tours count found caches and caches still to find under the choice", async () => {
    const t = await tours.save(owner, {
      name: "Finds",
      plan: plan([ids.GCFS1!, ids.GCFS2!, ids.GCFS4!]),
    });
    expect(t).toMatchObject({ foundCount: 2, stillToFind: 1 });
    expect(t.foundCacheIds).toEqual([ids.GCFS1, ids.GCFS2]);

    await users.setFoundSource(owner, "official");
    const listed = (await tours.list(owner)).find((x) => x.id === t.id)!;
    expect(listed).toMatchObject({ foundCount: 1, stillToFind: 2 });
    await users.setFoundSource(owner, "gctp");

    // Archived and unfound: can't be found any more, so not "still to find".
    await pg.db
      .updateTable("caches")
      .set({ archived: true })
      .where("id", "=", ids.GCFS4!)
      .execute();
    const print = (await tours.footprints(owner)).find((x) => x.id === t.id)!;
    expect(print).toMatchObject({ foundCount: 2, stillToFind: 0 });
  });
});
