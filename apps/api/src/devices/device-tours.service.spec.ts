// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Devices, type Tours } from "@gctp/shared";
import { describe, expect, it } from "vitest";
import type { CachesRepository } from "../caches/caches.repository.js";
import type { SavedToursRepository } from "../saved-tours/saved-tours.repository.js";
import {
  haversine,
  type CourseRequest,
  type LngLat,
} from "./course-geometry.js";
import type { CourseService } from "./course-service.client.js";
import {
  COURSE_MAX_POINTS,
  DeviceToursService,
  type CoursePointForm,
} from "./device-tours.service.js";

/** Metres east and north of a made-up origin on the equator. */
type Xy = readonly [number, number];
const M_PER_DEG = (6_371_008.8 * Math.PI) / 180;
const ll = ([x, y]: Xy): [number, number] => [x / M_PER_DEG, y / M_PER_DEG];
const metresApart = (a: LngLat, b: LngLat) => haversine(a, b);

/** A path along the corners with a vertex every ~15 m. */
function along(...corners: Xy[]): Xy[] {
  return corners.flatMap((b, i) => {
    if (i === 0) return [b];
    const a = corners[i - 1]!;
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 15);
    return Array.from({ length: n }, (_, k): Xy => {
      const t = (k + 1) / n;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    });
  });
}

interface Leg {
  /** Cache the leg goes to; 0 = back to the start. */
  to: number;
  path: Xy[];
  /** Where the cache is, when not at the leg's end. */
  cacheAt?: Xy;
  /** Vertex ranges without a path (ADR-0051). */
  offPath?: [number, number][];
}

/** A saved plan with these legs; the polyline joins them, repeated points left out. */
function storedPlan(legs: Leg[]): Tours.StoredPlan {
  const line = (coordinates: [number, number][]) => ({
    type: "LineString" as const,
    coordinates,
  });
  const polyline: [number, number][] = [];
  const planLegs = legs.map((leg, index): Tours.PlanLeg => {
    const coords = leg.path.map(ll);
    for (const p of coords) {
      const last = polyline[polyline.length - 1];
      if (last && last[0] === p[0] && last[1] === p[1]) continue;
      polyline.push(p);
    }
    const meters = coords.reduce(
      (sum, p, i) => (i === 0 ? 0 : sum + haversine(coords[i - 1]!, p)),
      0,
    );
    const route = {
      meters,
      seconds: meters / 1.4,
      geometry: line(coords),
      ...(leg.offPath ? { offPath: leg.offPath } : {}),
    };
    return {
      index,
      fromCacheId: index === 0 ? 0 : legs[index - 1]!.to,
      toCacheId: leg.to,
      ...route,
      alternatives: [route],
      selectedAlternativeIndex: 0,
    };
  });
  const visits = legs.filter((l) => l.to > 0);
  const meters = planLegs.reduce((sum, l) => sum + l.meters, 0);
  return {
    orderedCacheIds: visits.map((l) => l.to),
    droppedCacheIds: [],
    droppedCaches: [],
    polyline: line(polyline),
    totals: { meters, seconds: meters / 1.4, visitMinutes: 0 },
    parking: {
      type: "user",
      point: { type: "Point", coordinates: polyline[0]! },
      reason: "test",
      fallback: false,
    },
    scoreBreakdown: {},
    legs: planLegs,
    caches: visits.map((l) => ({
      id: l.to,
      code: `GC${l.to}`,
      type: "Traditional",
      name: `Cache ${l.to}`,
      location: {
        type: "Point",
        coordinates: ll(l.cacheAt ?? l.path[l.path.length - 1]!),
      },
    })),
  };
}

/** What courseFit() asks of the course service for this plan. */
async function courseOf(
  plan: Tours.StoredPlan,
  form?: CoursePointForm,
): Promise<CourseRequest> {
  let sent: CourseRequest | undefined;
  const tours = {
    findById: async () => ({
      name: "Test tour",
      total_meters: String(plan.totals.meters),
      plan,
    }),
  } as unknown as SavedToursRepository;
  const courses: CourseService = {
    enabled: true,
    fit: async (req) => {
      sent = req;
      return Buffer.from("FIT");
    },
  };
  const service = new DeviceToursService(
    tours,
    courses,
    {} as CachesRepository,
  );
  await service.courseFit("user", "tour", form);
  return sent!;
}

const lengthOf = (req: CourseRequest) => req.points[req.points.length - 1]![2];
const distances = (req: CourseRequest) =>
  Object.fromEntries(req.coursePoints.map((p) => [p.name, p.distanceM]));

/** The spot on the course at this distance. */
function spotAt(req: CourseRequest, distanceM: number): LngLat {
  const i = req.points.findIndex((p) => p[2] >= distanceM);
  const b = req.points[i]!;
  const a = req.points[Math.max(0, i - 1)]!;
  const t = b[2] === a[2] ? 0 : (distanceM - a[2]) / (b[2] - a[2]);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function expectDistances(
  req: CourseRequest,
  expected: Record<string, number>,
  total: number,
): void {
  const got = distances(req);
  expect(Object.keys(got)).toEqual(Object.keys(expected));
  const off = Object.entries(expected)
    .filter(([code, m]) => Math.abs(got[code]! - m) > 5)
    .map(([code, m]) => `${code}: ${got[code]} instead of ${m}`);
  if (Math.abs(lengthOf(req) - total) > 5)
    off.push(`total: ${lengthOf(req)} instead of ${total}`);
  expect(off).toEqual([]);
}

/** The spot `d` metres along a square loop with 750 m sides. */
function onSquare(d: number): Xy {
  const side = Math.floor(d / 750) % 4;
  const r = d % 750;
  if (side === 0) return [r, 0];
  if (side === 1) return [750, r];
  if (side === 2) return [750 - r, 750];
  return [0, 750 - r];
}

/** Along the square from `from` to `to` metres, corners included. */
function squarePath(from: number, to: number): Xy[] {
  const corners = [750, 1500, 2250].filter((c) => c > from && c < to);
  return along(...[from, ...corners, to].map(onSquare));
}

/**
 * Five caches 30 m apart, then three single ones. The planner routes such a
 * group as one stop: straight lines between its members, and the next leg
 * starts at its FIRST member. So the drawn line goes 120 m back there, which
 * no leg counts.
 */
const groupTour = (): Leg[] => [
  { to: 1, path: squarePath(0, 300) },
  { to: 2, path: [onSquare(300), onSquare(330)] },
  { to: 3, path: [onSquare(330), onSquare(360)] },
  { to: 4, path: [onSquare(360), onSquare(390)] },
  { to: 5, path: [onSquare(390), onSquare(420)] },
  { to: 6, path: squarePath(300, 950) },
  { to: 7, path: squarePath(950, 1650) },
  { to: 8, path: squarePath(1650, 2500) },
  { to: 0, path: squarePath(2500, 3000) },
];

describe("course points of a downloaded course (FR-D2.2)", () => {
  it("puts the caches after a group of close ones where the route reaches them", async () => {
    const req = await courseOf(storedPlan(groupTour()));
    expectDistances(
      req,
      {
        GC1: 300,
        GC2: 330,
        GC3: 360,
        GC4: 390,
        GC5: 420,
        GC6: 1190, // 420 + 120 back to GC1 + 650
        GC7: 1890,
        GC8: 2740,
      },
      3240,
    );
  });

  it("keeps the later caches in place when one is missing from the saved tour", async () => {
    const plan = storedPlan(groupTour());
    plan.caches = plan.caches.filter((c) => c.id !== 7);
    expectDistances(
      await courseOf(plan),
      {
        GC1: 300,
        GC2: 330,
        GC3: 360,
        GC4: 390,
        GC5: 420,
        GC6: 1190,
        GC8: 2740,
      },
      3240,
    );
  });

  it("leaves only the course points out when asked: same name, same line", async () => {
    const plan = storedPlan(groupTour());
    const full = await courseOf(plan);
    expect(full.coursePoints).toHaveLength(8);
    expect(await courseOf(plan, "none")).toEqual({
      ...full,
      coursePoints: [],
    });
  });

  it("does not place a cache where the route only passes it on the way to an earlier one", async () => {
    const req = await courseOf(
      storedPlan([
        // Passes GC2 at 20 m, 300 m from the start.
        { to: 1, path: along([0, 0], [600, 0]) },
        { to: 2, path: along([600, 0], [600, 200], [300, 200], [300, 20]) },
        { to: 0, path: along([300, 20], [0, 20], [0, 0]) },
      ]),
    );
    expectDistances(req, { GC1: 600, GC2: 1280 }, 1600);
  });

  it("puts a cache at the far end of an out-and-back at the turn", async () => {
    const req = await courseOf(
      storedPlan([
        { to: 1, path: along([0, 0], [1000, 0]) },
        { to: 0, path: along([1000, 0], [0, 0]) },
      ]),
    );
    expectDistances(req, { GC1: 1000 }, 2000);
  });

  it("puts a cache beside the path at the spot where its leg ends", async () => {
    const req = await courseOf(
      storedPlan([
        { to: 1, path: along([0, 0], [300, 0]), cacheAt: [300, 25] },
        { to: 2, path: along([300, 0], [600, 0], [600, 300]) },
        { to: 0, path: along([600, 300], [0, 300], [0, 0]) },
      ]),
    );
    expectDistances(req, { GC1: 300, GC2: 900 }, 1800);
    const spot = spotAt(req, distances(req)["GC1"]!);
    expect(metresApart(spot, ll([300, 0]))).toBeLessThan(5);
  });

  it("keeps the spot where each leg ends when a long winding tour is thinned", async () => {
    // A ring of 1 km radius with 200 bends, a vertex every ~2 m.
    const VERTICES = 5000;
    const ring = Array.from({ length: VERTICES + 1 }, (_, i): Xy => {
      const a = ((i % VERTICES) / VERTICES) * 2 * Math.PI;
      const r = 1000 + 10 * Math.sin(200 * a);
      return [r * Math.cos(a), r * Math.sin(a)];
    });
    const stops = [0, 703, 1511, 2207, 3313, 4409, VERTICES];
    const legs = stops.slice(1).map(
      (end, i): Leg => ({
        to: end === VERTICES ? 0 : i + 1,
        path: ring.slice(stops[i], end + 1),
      }),
    );
    const req = await courseOf(storedPlan(legs));

    expect(req.points.length).toBeLessThanOrEqual(COURSE_MAX_POINTS);
    expect(req.coursePoints).toHaveLength(5);
    for (const [i, p] of req.coursePoints.entries()) {
      const end = ll(ring[stops[i + 1]!]!);
      const at = req.points.find((q) => q[0] === end[0] && q[1] === end[1]);
      expect(at, `${p.name}: a path point where its leg ends`).toBeDefined();
      expect(p.distanceM).toBe(at![2]);
    }
  });

  it("doesn't change with what the tour knows about stretches without a path", async () => {
    const legs = offPathTour();
    const known = await courseOf(storedPlan(legs));
    expect(known).toEqual(
      await courseOf(
        storedPlan(legs.map((l) => ({ ...l, offPath: undefined }))),
      ),
    );
    // Exactly these fields: a course service may refuse one it doesn't know.
    expect(known.coursePoints[0]).toEqual({
      name: "GC1",
      lng: ll([450, 0])[0],
      lat: 0,
      distanceM: 450,
    });
  });
});

/** A leg that starts and ends beside the path: `from` → along the path → `to`. */
function legBesidePath(to: number, from: Xy, path: Xy[], cache: Xy): Leg {
  const line = [from, ...path, cache];
  const n = line.length;
  return {
    to,
    path: line,
    offPath: [
      [0, 1],
      [n - 2, n - 1],
    ],
  };
}

/**
 * GC1 lies 150 m past the point where the path ends, in the same direction;
 * GC2 and GC3 are 20 m further in the field, no path between the three; GC4 is
 * at the path again.
 */
function offPathTour(): Leg[] {
  const toGc4 = along([300, 0], [600, 0], [600, 300]);
  return [
    legBesidePath(1, [0, 0], along([0, 0], [300, 0]), [450, 0]),
    {
      to: 2,
      path: [
        [450, 0],
        [450, 20],
      ],
      offPath: [[0, 1]],
    },
    {
      to: 3,
      path: [
        [450, 20],
        [450, 40],
      ],
      offPath: [[0, 1]],
    },
    { to: 4, path: [[450, 40], ...toGc4], offPath: [[0, 1]] },
    { to: 0, path: along([600, 300], [0, 300], [0, 0]) },
  ];
}

describe("course points where you leave the path (FR-D2.2, c=2)", () => {
  const spot = (req: CourseRequest, name: string): LngLat => {
    const p = req.coursePoints.find((c) => c.name === name)!;
    return [p.lng, p.lat];
  };

  /** Each label within a metre of its spot, and at the distance of that spot. */
  function expectSpots(req: CourseRequest, expected: Record<string, Xy>): void {
    expect(req.coursePoints.map((p) => p.name)).toEqual(Object.keys(expected));
    for (const [name, at] of Object.entries(expected)) {
      expect(metresApart(spot(req, name), ll(at)), name).toBeLessThan(1);
      const d = distances(req)[name]!;
      expect(
        metresApart(spotAt(req, d), ll(at)),
        `${name} on the line`,
      ).toBeLessThan(1);
    }
  }

  it("moves a label to the path and leaves those of a group without paths at their caches", async () => {
    const req = await courseOf(storedPlan(offPathTour()), "on-path");
    expectSpots(req, {
      "#1 GC1": [300, 0], // where the path ends, not at the cache
      "#2 GC2": [450, 20],
      "#3 GC3": [450, 40],
      "#4 GC4": [600, 300],
    });
    expect(distances(req)["#1 GC1"]).toBe(300);
    expect(req.coursePoints.map((p) => p.type)).toEqual(
      Array.from({ length: 4 }, () => "navaid"),
    );
  });

  it("keeps the label at the cache when its leg has no path at all, also when the saved place differs a little from the leg's end", async () => {
    const req = await courseOf(
      storedPlan([
        {
          to: 1,
          path: [
            [0, 0],
            [30, 0],
          ],
          cacheAt: [30, 5],
          offPath: [[0, 1]],
        },
        {
          to: 0,
          path: [
            [30, 0],
            [0, 0],
          ],
          offPath: [[0, 1]],
        },
      ]),
      "on-path",
    );
    expect(spot(req, "#1 GC1")).toEqual(ll([30, 5]));
  });

  it("takes the cache's own leg when the route passes the same spot twice", async () => {
    // Both caches are reached from the junction at (300, 0), 50 m to each side.
    const req = await courseOf(
      storedPlan([
        legBesidePath(1, [0, 0], along([0, 0], [300, 0]), [300, 50]),
        legBesidePath(
          2,
          [300, 50],
          along([300, 0], [600, 0], [600, -300], [300, -300], [300, 0]),
          [250, 40],
        ),
        {
          to: 0,
          path: [[250, 40], ...along([300, 0], [0, 0])],
          offPath: [[0, 1]],
        },
      ]),
      "on-path",
    );
    expectSpots(req, { "#1 GC1": [300, 0], "#2 GC2": [300, 0] });
    const d = distances(req);
    expect(d["#1 GC1"]).toBeCloseTo(300, 0);
    expect(d["#2 GC2"]).toBeCloseTo(300 + 50 + 50 + 1200, 0);
  });

  it("uses the last stretch of an edited leg that also leaves the path halfway", async () => {
    const path: Xy[] = [
      [0, 0],
      [200, 0],
      [250, 60], // via point beside the path
      [300, 0],
      [500, 0],
      [500, 80],
    ];
    const req = await courseOf(
      storedPlan([
        {
          to: 1,
          path,
          offPath: [
            [1, 2],
            [2, 3],
            [4, 5],
          ],
        },
        {
          to: 0,
          path: [
            [500, 80],
            [0, 0],
          ],
        },
      ]),
      "on-path",
    );
    expectSpots(req, { "#1 GC1": [500, 0] });
  });

  it("puts the label where the leg ends in a tour saved before stretches without a path were known", async () => {
    const req = await courseOf(
      storedPlan([
        { to: 1, path: along([0, 0], [300, 0]), cacheAt: [300, 80] },
        { to: 0, path: along([300, 0], [0, 0]) },
      ]),
      "on-path",
    );
    expectSpots(req, { "#1 GC1": [300, 0] });
  });

  it("puts the label at the first close pass in a tour without legs", async () => {
    const plan = storedPlan([
      { to: 1, path: along([0, 0], [307, 0]), cacheAt: [307, 25] },
      { to: 2, path: along([307, 0], [600, 0], [600, 300]) },
      { to: 0, path: along([600, 300], [0, 300], [0, 0]) },
    ]);
    plan.legs = [];
    const req = await courseOf(plan, "on-path");
    expectSpots(req, { "#1 GC1": [307, 0], "#2 GC2": [600, 300] });
  });

  it("numbers the caches as the web map does when one is missing from the saved tour", async () => {
    const plan = storedPlan(groupTour());
    plan.caches = plan.caches.filter((c) => c.id !== 2);
    const req = await courseOf(plan, "on-path");
    expect(req.coursePoints.map((p) => p.name)).toEqual([
      "#1 GC1",
      "#3 GC3",
      "#4 GC4",
      "#5 GC5",
      "#6 GC6",
      "#7 GC7",
      "#8 GC8",
    ]);
  });

  it("keeps every spot where the path is left in a full tour of 50 caches, within the point limit", async () => {
    // A winding ring; every cache lies 40 m outside it.
    const N = 50;
    const PER = 80;
    const at = (i: number, out = 0): Xy => {
      const a = (i / (N * PER)) * 2 * Math.PI;
      const r = 2000 + 15 * Math.sin(400 * a) + out;
      return [r * Math.cos(a), r * Math.sin(a)];
    };
    const legs = Array.from({ length: N }, (_, k): Leg => {
      const path = Array.from({ length: PER - 1 }, (_, i) =>
        at(k * PER + i + 1),
      );
      const from = k === 0 ? at(0) : at(k * PER - 1, 40);
      return legBesidePath(k + 1, from, path, at((k + 1) * PER - 1, 40));
    });
    const req = await courseOf(storedPlan(legs), "on-path");
    expect(req.points.length).toBeLessThanOrEqual(COURSE_MAX_POINTS);
    expect(req.coursePoints).toHaveLength(N);
    for (const [k, p] of req.coursePoints.entries()) {
      const left = ll(at((k + 1) * PER - 1));
      expect([p.lng, p.lat], p.name).toEqual(left);
      const hit = req.points.find((q) => q[0] === left[0] && q[1] === left[1]);
      expect(p.distanceM).toBe(hit![2]);
    }
  });
});

describe("the places of a tour's caches (FR-D2.7)", () => {
  const placesOf = (plan: Tours.StoredPlan) =>
    new DeviceToursService(
      {
        findById: async () => ({
          name: "Test tour",
          total_meters: "1",
          updated_at: new Date("2026-01-02T03:04:05.678Z"),
          plan,
        }),
      } as unknown as SavedToursRepository,
      { enabled: false } as CourseService,
      {} as CachesRepository,
    ).cachePlaces("user", "tour");

  const plan = () =>
    storedPlan([
      {
        to: 5,
        path: [
          [0, 0],
          [1000, 0],
        ],
      },
      {
        to: 3,
        path: [
          [1000, 0],
          [1000, 500],
        ],
      },
      {
        to: 9,
        path: [
          [1000, 500],
          [0, 500],
        ],
      },
      {
        to: 0,
        path: [
          [0, 500],
          [0, 0],
        ],
      },
    ]);

  it("lists lat, lon per cache in tour order, with the tour's rev, without a course service", async () => {
    const places = await placesOf(plan());
    expect(places).toEqual({
      v: 1,
      r: Date.UTC(2026, 0, 2, 3, 4, 5) / 1000,
      c: [0, 0.00899, 0.0045, 0.00899, 0.0045, 0],
    });
    expect(Devices.DeviceCachePlaces.parse(places)).toEqual(places);
  });

  it("keeps an empty place for a cache missing from the saved tour", async () => {
    const p = plan();
    p.caches = p.caches.filter((c) => c.id !== 3);
    const { c } = await placesOf(p);
    expect(c).toEqual([0, 0.00899, null, null, 0.0045, 0]);
  });

  it("stays far below the phone relay's limit for a full tour", async () => {
    const full = plan();
    full.orderedCacheIds = Array.from({ length: 50 }, (_, i) => i + 1);
    full.caches = full.orderedCacheIds.map((id) => ({
      ...full.caches[0]!,
      id,
      location: { type: "Point", coordinates: [-123.456789, -45.678912] },
    }));
    expect(JSON.stringify(await placesOf(full)).length).toBeLessThan(1200);
  });
});
