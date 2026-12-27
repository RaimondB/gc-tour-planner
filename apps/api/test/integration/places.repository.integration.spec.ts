// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Tours } from "@gctp/shared";
import { sql } from "kysely";
import { PlacesRepository } from "../../src/osm/places.repository.js";
import { ToursService } from "../../src/tours/tours.service.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

/** Lon-degree ≈ 68.5 km at lat 52, so 0.2° ≈ 13.7 km (> the 8 km town cap). */
const LAT = 52.0;
const PARK: [number, number] = [5.0, LAT];

async function seedPlace(
  pg: PostgresFixture,
  osmId: number,
  place: string,
  name: string,
  lng: number,
  lat: number,
): Promise<void> {
  await sql`
    INSERT INTO place_points (osm_id, place, name, geom)
    VALUES (${osmId}, ${place}, ${name},
      ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326))
  `.execute(pg.db);
}

describe("PlacesRepository.resolvePlaceLabel at one point (PostGIS via Testcontainers, ADR-0036)", () => {
  let pg: PostgresFixture;
  let repo: PlacesRepository;

  beforeAll(async () => {
    pg = await startPostgres();
    repo = new PlacesRepository(pg.db);

    // A named park (~600 m radius) centred on PARK.
    await sql`
      INSERT INTO landuse_polygons (osm_id, osm_type, kind, name, geom)
      VALUES (1, 'w', 'park', 'Bospark',
        ST_Multi(ST_Buffer(
          ST_SetSRID(ST_MakePoint(${PARK[0]}, ${PARK[1]}), 4326)::geography, 600
        )::geometry))
    `.execute(pg.db);

    // A town sitting just inside the park (to prove containment beats nearest).
    await seedPlace(pg, 10, "town", "Parktown", 5.001, LAT);
    // A town with a near-by village (to prove the closest of the two wins).
    await seedPlace(pg, 11, "town", "Townsville", 5.2, LAT);
    await seedPlace(pg, 12, "village", "Villyton", 5.205, LAT);
    // A lone village with no town within 8 km.
    await seedPlace(pg, 13, "village", "Hamville", 5.5, LAT);
  });

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("names a tour by the named park it sits inside (beats a nearer town)", async () => {
    expect(await repo.resolvePlaceLabel([PARK])).toBe("Bospark");
  });

  it("takes the nearest of a town and a village", async () => {
    // Villyton is ~340 m from Townsville.
    expect(await repo.resolvePlaceLabel([[5.2, LAT]])).toBe("Townsville");
    expect(await repo.resolvePlaceLabel([[5.205, LAT]])).toBe("Villyton");
  });

  it("falls back to the nearest village when no town is within range", async () => {
    // ~13.7 km from Townsville (beyond the 8 km town cap); Hamville is here.
    expect(await repo.resolvePlaceLabel([[5.5, LAT]])).toBe("Hamville");
  });

  it("returns null when nothing is within range and not inside a named area", async () => {
    expect(await repo.resolvePlaceLabel([[6.0, LAT]])).toBeNull();
  });
});

/** Around an origin far from the fixtures above: metres east, metres north. */
const at = (e: number, n: number): [number, number] => [
  9.0 + e / (111_320 * Math.cos((53.0 * Math.PI) / 180)),
  53.0 + n / 110_574,
];

/** A closed square loop of side `m`, its south-west corner at (e, n). */
const square = (e: number, n: number, m: number): [number, number][] => [
  at(e, n),
  at(e + m, n),
  at(e + m, n + m),
  at(e, n + m),
  at(e, n),
];

/** The real service around the real repository; only the planner is faked. */
async function plannedLabel(
  places: PlacesRepository,
  route: [number, number][],
): Promise<string | undefined> {
  const plan: Tours.PlanResult = {
    orderedCacheIds: [1, 2],
    droppedCacheIds: [],
    droppedCaches: [],
    polyline: { type: "LineString", coordinates: route },
    totals: { meters: 8300, seconds: 6000, visitMinutes: 0 },
    parking: {
      type: "osrm-nearest",
      point: { type: "Point", coordinates: route[0]! },
      reason: "test",
      fallback: false,
    },
    scoreBreakdown: {},
    legs: [],
  };
  const none = null as never;
  const service = new ToursService(
    none,
    { planLoop: async () => plan } as unknown as Tours.TourPlannerStrategy,
    none,
    { get: () => "greedy" } as never,
    none,
    {
      findByIds: async (_owner: string, ids: number[]) =>
        ids.map((id) => ({ id })),
      findAdventureStages: async () => [],
    } as never,
    none,
    none,
    none,
    none,
    none,
    none,
    places,
  );
  const result = await service.planLoop("owner", {
    cacheIds: plan.orderedCacheIds,
  } as unknown as Tours.PlanLoopInput);
  return result.placeLabel;
}

describe("a planned tour's place label (ADR-0036)", () => {
  let pg: PostgresFixture;
  let repo: PlacesRepository;
  let nextId = 100;

  const place = (kind: string, name: string, e: number, n: number) =>
    seedPlace(pg, nextId++, kind, name, ...at(e, n));

  /** A named forest: the rectangle from (e, n), `w` by `h` metres. */
  async function forest(
    name: string,
    e: number,
    n: number,
    w: number,
    h: number,
  ): Promise<void> {
    const [west, south] = at(e, n);
    const [east, north] = at(e + w, n + h);
    await sql`
      INSERT INTO landuse_polygons (osm_id, osm_type, kind, name, geom)
      VALUES (${nextId++}, 'w', 'forest', ${name},
        ST_Multi(ST_MakeEnvelope(${west}, ${south}, ${east}, ${north}, 4326)))
    `.execute(pg.db);
  }

  beforeAll(async () => {
    pg = await startPostgres();
    repo = new PlacesRepository(pg.db);
  });

  beforeEach(async () => {
    await sql`TRUNCATE place_points, landuse_polygons`.execute(pg.db);
  });

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("names a walk around a village after it, not after a town 5 km away", async () => {
    await place("village", "Elmwick", 1000, 1000);
    await place("town", "Marketbridge", 1000, 6000);
    expect(await plannedLabel(repo, square(0, 0, 2000))).toBe("Elmwick");
  });

  it("uses the place most of the walk is around, not the one it starts in", async () => {
    // Two villages: a town would also win for being a town.
    await place("village", "Elmwick", 0, 0);
    await place("village", "Oakhollow", 3000, 0);
    const route = [at(0, 0), ...square(2500, 0, 1000), at(0, 0)];
    expect(await plannedLabel(repo, route)).toBe("Oakhollow");
  });

  it("ignores a forest the walk only starts in", async () => {
    await forest("Fernwood", -300, -300, 600, 600);
    await place("village", "Elmwick", 1000, 1000);
    expect(await plannedLabel(repo, square(0, 0, 2000))).toBe("Elmwick");
  });

  it("uses the forest most of the walk is in, also when it starts outside", async () => {
    // The loop's west side (a quarter of it) and its start are outside, and a
    // track cuts the forest in two.
    await forest("Fernwood", 100, -100, 1000, 2200);
    await forest("Fernwood", 1110, -100, 1000, 2200);
    await place("village", "Elmwick", 0, 0);
    expect(await plannedLabel(repo, square(0, 0, 2000))).toBe("Fernwood");
  });

  it("counts distance walked, not the route's vertices", async () => {
    await place("village", "Elmwick", 0, 0);
    await place("village", "Oakhollow", 3000, 0);
    // 300 vertices wind through the first 300 m; the other 3 km are one line.
    const winding = Array.from({ length: 300 }, (_, k) => at(k, k % 2));
    const route = [...winding, at(3300, 0)];
    expect(await plannedLabel(repo, route)).toBe("Oakhollow");
    expect(await plannedLabel(repo, winding)).toBe("Elmwick");
  });

  it("counts a hamlet or suburb only without a city, town or village in range", async () => {
    await place("hamlet", "Nettle End", 1000, 1000);
    await place("suburb", "Marketbridge East", 1100, 1000);
    await place("village", "Elmwick", 1000, 3500);
    expect(await plannedLabel(repo, square(0, 0, 2000))).toBe("Elmwick");
    await sql`DELETE FROM place_points WHERE place = 'village'`.execute(pg.db);
    expect(await plannedLabel(repo, square(0, 0, 1000))).toBe("Nettle End");
  });

  it("gives a tie to the place nearest the start", async () => {
    // Out and back along a line, half of it nearer to each village.
    await place("village", "Oakhollow", 2100, 0);
    await place("village", "Elmwick", -100, 0);
    const there = [at(0, 0), at(2000, 0), at(0, 0)];
    const back = [at(2000, 0), at(0, 0), at(2000, 0)];
    expect(await plannedLabel(repo, there)).toBe("Elmwick");
    expect(await plannedLabel(repo, back)).toBe("Oakhollow");
  });

  it("looks 8 km for a town and 4 km for a village, in every direction", async () => {
    const here = [at(0, 0), at(0, 0)];
    for (const [e, n] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      await sql`TRUNCATE place_points`.execute(pg.db);
      await place("village", "Elmwick", e * 4100, n * 4100);
      await place("town", "Marketbridge", e * 8100, n * 8100);
      expect(await plannedLabel(repo, here)).toBeUndefined();
      await place("town", "Millford", e * 7900, n * 7900);
      expect(await plannedLabel(repo, here)).toBe("Millford");
      await place("village", "Oakhollow", e * 3900, n * 3900);
      expect(await plannedLabel(repo, here)).toBe("Oakhollow");
    }
  });

  it("names a route without length after the place it is at", async () => {
    await place("village", "Elmwick", 200, 0);
    expect(await plannedLabel(repo, [at(0, 0), at(0, 0)])).toBe("Elmwick");
  });

  it("gives the same route the same name every time", async () => {
    await place("village", "Elmwick", 0, 1000);
    await place("village", "Oakhollow", 2000, 1000);
    const names = new Set<string | undefined>();
    for (let k = 0; k < 5; k++)
      names.add(await plannedLabel(repo, square(0, 0, 2000)));
    expect(names.size).toBe(1);
  });

  it("still plans, without a label, when the lookup fails", async () => {
    const broken = {
      resolvePlaceLabel: () => Promise.reject(new Error("no database")),
    } as unknown as PlacesRepository;
    expect(await plannedLabel(broken, square(0, 0, 2000))).toBeUndefined();
  });
});
