// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// A cluster can hold more caches than one tour (FR-T3). The request with all of
// them was refused; now the ones nearest the centre are planned. From the
// request body to the plan, with real PostGIS and a straight-line OSRM.

import { NotFoundException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { AuthUser } from "@gctp/shared/auth";
import { Tours } from "@gctp/shared";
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
import { CacheLanduseRepository } from "../../src/caches/cache-landuse.repository.js";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { LanduseProfilesRepository } from "../../src/landuse-profiles/landuse-profiles.repository.js";
import { CarRoadsRepository } from "../../src/osm/car-roads.repository.js";
import { ParkingFacilitiesRepository } from "../../src/osm/parking-facilities.repository.js";
import { PlacesRepository } from "../../src/osm/places.repository.js";
import type {
  OsrmClient,
  OsrmLeg,
  TableOptions,
} from "../../src/routing/osrm.client.js";
import { RoutingRepository } from "../../src/routing/routing.repository.js";
import { RoutingService } from "../../src/routing/routing.service.js";
import { GreedyTspPlanner } from "../../src/tours/strategies/greedy/greedy-tsp-planner.js";
import type { SolverClient } from "../../src/tours/strategies/solver/solver-client.js";
import { SolverTourPlanner } from "../../src/tours/strategies/solver/solver-tour-planner.js";
import { ToursController } from "../../src/tours/tours.controller.js";
import { ToursService } from "../../src/tours/tours.service.js";
import {
  fakeComputePool,
  makeCachesService,
  makeOsrmVersion,
  makeUser,
  subsetTable,
} from "./integration-helpers.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

type LngLat = [number, number];

const LIMIT = Tours.MAX_LOOP_CACHES;
const CENTER: LngLat = [5.12, 52.09];
const M_PER_DEG_LAT = 111_195;
const M_PER_DEG_LNG = M_PER_DEG_LAT * Math.cos((CENTER[1] * Math.PI) / 180);

/** The point `east` and `north` metres from the centre. */
const at = (east: number, north: number): LngLat => [
  CENTER[0] + east / M_PER_DEG_LNG,
  CENTER[1] + north / M_PER_DEG_LAT,
];

const metres = (a: LngLat, b: LngLat) =>
  Math.hypot((b[0] - a[0]) * M_PER_DEG_LNG, (b[1] - a[1]) * M_PER_DEG_LAT);

const straight = (from: LngLat, to: LngLat): OsrmLeg => ({
  meters: metres(from, to),
  seconds: metres(from, to) / 1.4,
  geometry: { type: "LineString", coordinates: [from, to] },
});

const osrm = {
  route: async (from: LngLat, to: LngLat) => straight(from, to),
  routeAlternatives: async (from: LngLat, to: LngLat) => [straight(from, to)],
  routeMulti: async () => null,
  table: async (
    coords: readonly LngLat[],
    _profile?: unknown,
    opts: TableOptions = {},
  ) =>
    subsetTable(
      coords.map((a) => coords.map((b) => straight(a, b))),
      opts,
    ),
  nearest: async (point: LngLat) => point,
} as unknown as OsrmClient;

/** Visits every stop it gets, in the order it gets them. */
const visitsAll: SolverClient = {
  health: async () => true,
  plan: async (req) => ({
    orderedCacheIds: req.caches.map((c) => c.id),
    totalMeters: 0,
    totalSeconds: 0,
    visitedCount: req.caches.length,
  }),
};

describe("planning more caches than a tour holds (FR-T3)", () => {
  let pg: PostgresFixture;
  let controller: ToursController;
  let getMatrix: ReturnType<typeof vi.spyOn>;
  let user: AuthUser;

  beforeAll(async () => {
    pg = await startPostgres();
    const cachesRepo = new CachesRepository(pg.db);
    const caches = makeCachesService(pg.db);
    const cacheLanduse = new CacheLanduseRepository(pg.db);
    const routingRepo = new RoutingRepository(pg.db);
    const osrmVersion = makeOsrmVersion();
    const routing = new RoutingService(routingRepo, osrm, osrmVersion);
    getMatrix = vi.spyOn(routing, "getMatrix");
    const parking = new ParkingFacilitiesRepository(pg.db);
    const greedy = new GreedyTspPlanner(
      caches,
      cachesRepo,
      cacheLanduse,
      routing,
      routingRepo,
      osrm,
      osrmVersion,
      parking,
      new CarRoadsRepository(pg.db),
      new LanduseProfilesRepository(pg.db),
      fakeComputePool(),
      null as never, // saved tours: only for finding clusters
    );
    const service = new ToursService(
      greedy,
      greedy,
      new SolverTourPlanner(greedy, caches, routing, osrm, visitsAll, parking),
      { get: () => undefined } as unknown as ConfigService,
      caches,
      cachesRepo,
      cacheLanduse,
      routing,
      routingRepo,
      osrm,
      osrmVersion,
      null as never, // Adventure Lab import: not for planning
      new PlacesRepository(pg.db),
    );
    controller = new ToursController(service, null as never);
  });

  beforeEach(async () => {
    user = { id: await makeUser(pg.db) } as AuthUser;
    getMatrix.mockClear();
  });

  afterAll(async () => {
    await stopPostgres(pg);
  });

  let nextCode = 1;
  async function addCache(
    location: LngLat,
    adventureId: string | null = null,
  ): Promise<number> {
    const code = `GCTEST${nextCode++}`;
    const row = await pg.db
      .insertInto("caches")
      .values({
        owner_id: user.id,
        source: "gpx",
        source_id: code,
        code,
        type: adventureId ? "Adventure Lab" : "Traditional",
        name: `Test cache ${code}`,
        location: sql<string>`ST_SetSRID(ST_MakePoint(${location[0]}, ${location[1]}), 4326)::geography`,
        adventure_id: adventureId,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return Number(row.id);
  }

  /**
   * `pairs` × 2 caches, each pair on opposite sides of the centre and 20 m
   * farther out than the one before. Added from the outside in, so the lowest
   * ids are the farthest. Returned nearest first.
   */
  async function addAround(pairs: number): Promise<number[]> {
    const ids: number[] = [];
    for (let k = pairs; k >= 1; k -= 1) {
      const east = Math.cos(k * 2.4) * k * 20;
      const north = Math.sin(k * 2.4) * k * 20;
      ids.unshift(await addCache(at(east, north)));
      ids.unshift(await addCache(at(-east, -north)));
    }
    return ids;
  }

  const plan = (cacheIds: number[], more: object = {}) =>
    controller.plan(user, { cacheIds, distanceBudgetMeters: 25_000, ...more });

  const overLimit = (p: Tours.PlanResult) =>
    p.droppedCaches
      .filter((d) => d.reason === "candidate-cap")
      .map((d) => d.id);
  /** What the planner got: in the tour, or trimmed from it for another reason. */
  const chosen = (p: Tours.PlanResult) => {
    const left = new Set(overLimit(p));
    return [...p.orderedCacheIds, ...p.droppedCacheIds].filter(
      (id) => !left.has(id),
    );
  };
  const sorted = (ids: readonly number[]) => [...ids].sort((a, b) => a - b);

  it("plans the 50 nearest the centre of a cluster of 64 and names the other 14", async () => {
    const ids = await addAround(32);
    const result = await plan(ids);
    expect(result.orderedCacheIds.length).toBeGreaterThan(1);
    expect(sorted(chosen(result))).toEqual(sorted(ids.slice(0, LIMIT)));
    expect(sorted(overLimit(result))).toEqual(sorted(ids.slice(LIMIT)));
  });

  it("chooses the same caches again, also from the plan's own caches", async () => {
    const ids = await addAround(32);
    const first = await plan(ids);
    const again = await plan([...ids].reverse());
    // What Replan of a saved tour sends: its stops and its left-out caches.
    const replanned = await plan([
      ...first.orderedCacheIds,
      ...first.droppedCacheIds,
    ]);
    for (const other of [again, replanned]) {
      expect(sorted(chosen(other))).toEqual(sorted(chosen(first)));
      expect(sorted(overLimit(other))).toEqual(sorted(overLimit(first)));
    }
  });

  it("takes an Adventure Lab whole, with the stages that weren't sent", async () => {
    const ordinary = await addAround(26);
    const lab = [
      await addCache(at(5, 0), "lab-near"),
      await addCache(at(-5, 0), "lab-near"),
      await addCache(at(0, 5), "lab-near"),
      await addCache(at(0, -5), "lab-near"),
    ];
    const farLab = [
      await addCache(at(900, 0), "lab-far"),
      await addCache(at(-900, 0), "lab-far"),
    ];
    const result = await plan([...ordinary, lab[0]!, ...farLab]);
    expect(chosen(result)).toHaveLength(LIMIT);
    expect(chosen(result)).toEqual(expect.arrayContaining(lab));
    expect(sorted(overLimit(result))).toEqual(
      sorted([...ordinary.slice(LIMIT - lab.length), ...farLab]),
    );
    // The walking distances are only looked up for the chosen caches.
    for (const [, matrixIds] of getMatrix.mock.calls as [string, number[]][])
      expect(matrixIds.length).toBeLessThanOrEqual(LIMIT);
  });

  it("still refuses ids that aren't the user's", async () => {
    const ids = await addAround(32);
    const mine = user;
    user = { id: await makeUser(pg.db) } as AuthUser;
    const theirs = await addCache(CENTER);
    user = mine;
    await expect(plan([...ids, theirs])).rejects.toThrow(NotFoundException);
  });

  const parkingAt = (id: number, [lng, lat]: LngLat) =>
    pg.db
      .insertInto("additional_waypoints")
      .values({
        cache_id: id,
        type: "parking",
        location: sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`,
      })
      .execute();
  const parkingOwners = async (cacheIds: number[], more: object = {}) =>
    (await controller.parkingOptions(user, { cacheIds, ...more })).options.map(
      (o) => o.ownerCacheId,
    );

  it("shows the parking near the caches it would plan", async () => {
    const ids = await addAround(32);
    await parkingAt(ids[0]!, at(30, 0));
    await parkingAt(ids[63]!, at(700, 0));
    expect(await parkingOwners(ids)).toEqual([ids[0]]);
  });

  it("shows the parking near a lab's far stage only when the plan takes the lab whole", async () => {
    const ordinary = await addAround(25);
    const lab = [
      await addCache(at(5, 0), "lab"),
      await addCache(at(900, 0), "lab"),
      await addCache(at(-900, 0), "lab"),
    ];
    // 53 caches: the lab goes in whole, or its near stage alone.
    await parkingAt(lab[1]!, at(890, 0));
    const ids = [...ordinary, ...lab];
    for (const completeAdventuresOnly of [true, false]) {
      const planned = chosen(await plan(ids, { completeAdventuresOnly }));
      expect(planned.includes(lab[1]!)).toBe(completeAdventuresOnly);
      expect(await parkingOwners(ids, { completeAdventuresOnly })).toEqual(
        completeAdventuresOnly ? [lab[1]] : [],
      );
    }
    expect(await parkingOwners(ids)).toEqual([lab[1]]);
  });
});
