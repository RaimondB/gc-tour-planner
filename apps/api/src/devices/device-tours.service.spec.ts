// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Tours } from "@gctp/shared";
import { describe, expect, it } from "vitest";
import type { CachesRepository } from "../caches/caches.repository.js";
import type { SavedToursRepository } from "../tours/saved-tours.repository.js";
import {
  haversine,
  type CourseRequest,
  type LngLat,
} from "./course-geometry.js";
import type { CourseService } from "./course-service.client.js";
import {
  COURSE_MAX_POINTS,
  DeviceToursService,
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
    const route = { meters, seconds: meters / 1.4, geometry: line(coords) };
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
  coursePoints?: boolean,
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
  await service.courseFit("user", "tour", coursePoints);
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
    expect(await courseOf(plan, false)).toEqual({ ...full, coursePoints: [] });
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
});
