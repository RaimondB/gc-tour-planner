// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  buildCourse,
  haversine,
  simplify,
  thinPath,
  type LngLat,
} from "./course-geometry.js";

// ~11 m per 0.0001° of latitude.
const line = (n: number, lng = 5.9): LngLat[] =>
  Array.from({ length: n }, (_, i) => [lng, 51.9 + i * 0.0001] as const);

describe("course geometry (FR-D2)", () => {
  it("simplify drops collinear points and keeps both ends", () => {
    const out = simplify(line(50), 1);
    expect(out).toEqual([line(50)[0], line(50)[49]]);
  });

  it("simplify keeps a corner sharper than the tolerance", () => {
    const corner: LngLat[] = [
      [5.9, 51.9],
      [5.9, 51.901],
      [5.902, 51.901],
    ];
    expect(simplify(corner, 5)).toHaveLength(3);
  });

  it("thinPath caps the point count on a wiggly path", () => {
    const wiggle: LngLat[] = Array.from(
      { length: 3000 },
      (_, i) => [5.9 + (i % 2) * 0.00005, 51.9 + i * 0.00005] as const,
    );
    expect(thinPath(wiggle, 600).length).toBeLessThanOrEqual(600);
  });

  it("distances along the course are cumulative and match the path length", () => {
    const path = line(11); // ~111 m
    const c = buildCourse("T", path, [], 600);
    expect(c.points[0]![2]).toBe(0);
    expect(c.points.at(-1)![2]).toBeCloseTo(haversine(path[0]!, path[10]!), 0);
  });

  it("places caches by cumulative leg metres, scaled to the drawn path", () => {
    // Out and back along one line: 0 → 1000 m → 0. Legs: 500 + 500 + 1000 back.
    const out = Array.from(
      { length: 91 },
      (_, i) => [5.9, 51.9 + i * 0.0001] as LngLat,
    );
    const path = [...out, ...out.slice(0, -1).reverse()];
    const total = buildCourse("T", path, [], 10_000).points.at(-1)![2];
    const c = buildCourse(
      "T",
      path,
      [
        { code: "GC1", at: out[45]!, legMeters: 500 },
        { code: "GC2", at: out[90]!, legMeters: 500 },
      ],
      10_000,
      2000,
    );
    expect(c.coursePoints.map((p) => p.name)).toEqual(["GC1", "GC2"]);
    expect(c.coursePoints[0]!.distanceM).toBeCloseTo(total / 4, 0);
    expect(c.coursePoints[1]!.distanceM).toBeCloseTo(total / 2, 0);
  });

  it("without legs, a loop that returns past the first cache keeps it near the start", () => {
    // A square loop starting and ending at the same corner; a cache 10 m from the start.
    const sq: LngLat[] = [
      [5.9, 51.9],
      [5.9, 51.902],
      [5.903, 51.902],
      [5.903, 51.9],
      [5.9, 51.9],
    ];
    const dense = sq.flatMap((p, i) => {
      if (i === 0) return [p];
      const a = sq[i - 1]!;
      return Array.from({ length: 20 }, (_, k) => {
        const t = (k + 1) / 20;
        return [a[0] + (p[0] - a[0]) * t, a[1] + (p[1] - a[1]) * t] as LngLat;
      });
    });
    const c = buildCourse(
      "T",
      dense,
      [
        { code: "GC1", at: [5.9, 51.9001] },
        { code: "GC2", at: [5.903, 51.901] },
      ],
      10_000,
    );
    const total = c.points.at(-1)![2];
    expect(c.coursePoints[0]!.distanceM).toBeLessThan(50);
    expect(c.coursePoints[1]!.distanceM).toBeGreaterThan(total / 2);
    expect(c.coursePoints[1]!.distanceM).toBeLessThan(total);
  });
});
