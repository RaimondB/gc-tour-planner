// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// ADR-0050 / FR-M17 cache-density overlay: the pool is cluster discovery's —
// the map's filters, never found caches, saved-tour caches left out on
// request, an Adventure Lab counted once. Real PostGIS via Testcontainers.

import { Tours } from "@gctp/shared";
import { cellToLatLng, latLngToCell } from "h3-js";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { DensityGridService } from "../../src/tours/density-grid.service.js";
import { SavedToursRepository } from "../../src/saved-tours/saved-tours.repository.js";
import { SavedToursService } from "../../src/saved-tours/saved-tours.service.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const [LAT, LNG] = cellToLatLng(
  latLngToCell(52.0, 5.95, Tours.DENSITY_BASE_RES),
);
const CELL = latLngToCell(LAT, LNG, Tours.DENSITY_BASE_RES);
const VIEW = { west: 5.9, south: 51.98, east: 6.0, north: 52.02, res: 8 };

describe("cache-density grid (FR-M17)", () => {
  let pg: PostgresFixture;
  let ownerId: string;
  let density: DensityGridService;
  let n = 0;

  async function cache(
    owner: string,
    type: string,
    extra: { adventure_id?: string; stage_sequence?: number } = {},
  ): Promise<number> {
    n++;
    const row = await pg.db
      .insertInto("caches")
      .values({
        owner_id: owner,
        source: "gpx",
        source_id: `GCD${n}`,
        code: `GCD${n}`,
        type,
        name: `density ${n}`,
        location: sql<string>`ST_SetSRID(ST_MakePoint(${LNG + (n % 5) * 0.0002}, ${LAT + (n % 3) * 0.0002}), 4326)::geography`,
        raw: { test: true },
        ...extra,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return Number(row.id);
  }

  const countAtCell = async (input: Partial<Tours.DensityGridInput>) => {
    const grid = await density.grid(
      ownerId,
      Tours.DensityGridInput.parse({ ...VIEW, ...input }),
    );
    return grid.cells.find((c) => c.h3 === CELL)?.count ?? 0;
  };

  beforeAll(async () => {
    pg = await startPostgres();
    const [owner, other] = await pg.db
      .insertInto("users")
      .values([
        { email: "dense@gctp.local", display_name: "Dense" },
        { email: "dense-other@gctp.local", display_name: "Other" },
      ])
      .returning("id")
      .execute();
    ownerId = owner!.id;

    const trad: number[] = [];
    for (let i = 0; i < 9; i++) trad.push(await cache(ownerId, "Traditional"));
    for (let i = 0; i < 3; i++) await cache(ownerId, "Mystery");
    for (let s = 1; s <= 3; s++)
      await cache(ownerId, "Adventure Lab", {
        adventure_id: "adv-1",
        stage_sequence: s,
      });
    for (let i = 0; i < 5; i++) await cache(other!.id, "Traditional");

    // One found, two in a saved tour.
    await pg.db
      .insertInto("cache_finds")
      .values({ cache_id: trad[6]!, user_id: ownerId, source: "manual" })
      .execute();
    const repo = new SavedToursRepository(pg.db);
    await new SavedToursService(repo, new CachesRepository(pg.db)).save(
      ownerId,
      {
        name: "Saved",
        plan: {
          orderedCacheIds: [trad[7]!, trad[8]!],
          droppedCacheIds: [],
          polyline: {
            type: "LineString",
            coordinates: [
              [LNG, LAT],
              [LNG + 0.001, LAT],
              [LNG, LAT],
            ],
          },
          totals: { meters: 1000, seconds: 900, visitMinutes: 10 },
          parking: {
            type: "user",
            point: { type: "Point", coordinates: [LNG, LAT] },
            reason: "test",
            fallback: false,
          },
          scoreBreakdown: { density: 0.8, budgetFit: 1 },
          legs: [],
        },
      },
    );
    density = new DensityGridService(new CachesRepository(pg.db), repo);
  });

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("applies the map's filters and leaves out found and saved-tour caches", async () => {
    // 9 traditionals − 1 found − 2 in a saved tour.
    expect(await countAtCell({ hardFilters: { types: ["Traditional"] } })).toBe(
      6,
    );
  });

  it("counts an Adventure Lab once, and not at all when labs don't join clusters", async () => {
    // 6 traditionals + 3 mysteries + 1 adventure (3 stages).
    expect(await countAtCell({})).toBe(10);
    // Saved-tour caches back in (8 + 3), labs out.
    expect(
      await countAtCell({
        excludeSavedTourCaches: false,
        includeAdventuresInClustering: false,
      }),
    ).toBe(11);
  });

  it("never counts another user's caches", async () => {
    const grid = await density.grid(
      ownerId,
      Tours.DensityGridInput.parse({
        ...VIEW,
        hardFilters: { types: ["Traditional"] },
      }),
    );
    expect(Math.max(...grid.cells.map((c) => c.count))).toBe(6);
  });

  it("refuses a view far too big for the resolution", async () => {
    await expect(
      density.grid(
        ownerId,
        Tours.DensityGridInput.parse({
          west: 0,
          south: 40,
          east: 20,
          north: 60,
          res: 8,
        }),
      ),
    ).rejects.toThrow(RangeError);
  });
});
