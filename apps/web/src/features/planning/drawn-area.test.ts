// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  areaCandidate,
  metresBetween,
  pointInRing,
  ringAreaM2,
  ringCentroid,
  ringSearchCircle,
  thinStroke,
  type Ring,
} from "./drawn-area.js";

// ~1.4 km × 2.2 km box around Utrecht centre.
const box: Ring = [
  [5.11, 52.08],
  [5.13, 52.08],
  [5.13, 52.1],
  [5.11, 52.1],
];
const cache = (id: number, lng: number, lat: number) => ({
  id,
  location: { coordinates: [lng, lat] },
});

describe("drawn area (ADR-0048)", () => {
  it("knows what's inside, including a concave shape", () => {
    expect(pointInRing([5.12, 52.09], box)).toBe(true);
    expect(pointInRing([5.14, 52.09], box)).toBe(false);
    // An L-shape: the notch is outside.
    const ell: Ring = [
      [0, 0],
      [2, 0],
      [2, 1],
      [1, 1],
      [1, 2],
      [0, 2],
    ];
    expect(pointInRing([0.5, 1.5], ell)).toBe(true);
    expect(pointInRing([1.5, 1.5], ell)).toBe(false);
  });

  it("has a centre and a covering search circle", () => {
    const c = ringCentroid(box);
    expect(c[0]).toBeCloseTo(5.12, 6);
    expect(c[1]).toBeCloseTo(52.09, 6);
    const s = ringSearchCircle(box);
    for (const p of box)
      expect(metresBetween(s.center, p)).toBeLessThanOrEqual(s.radiusM);
    expect(ringAreaM2(box)).toBeGreaterThan(2_000_000);
  });

  it("picks the caches inside, minus saved-tour ones, nearest the centre first", () => {
    const caches = [
      cache(1, 5.12, 52.09), // centre
      cache(2, 5.125, 52.095),
      cache(3, 5.129, 52.099), // corner, farthest
      cache(4, 5.2, 52.09), // outside
      cache(5, 5.121, 52.091), // in a saved tour
      cache(1, 5.12, 52.09), // duplicate
    ];
    const r = areaCandidate(box, caches, { skipIds: new Set([5]) });
    expect(r).toEqual({ ids: [1, 2, 3], inside: 4, leftOutSaved: 1 });
  });

  it("holds the 200 nearest the centre of a larger area", () => {
    const caches = Array.from({ length: 201 }, (_, i) =>
      cache(i + 1, 5.12 + i / 100_000, 52.09),
    );
    const r = areaCandidate(box, [...caches].reverse());
    expect(r.ids).toEqual(caches.slice(0, 200).map((c) => c.id));
    expect(r.inside).toBe(201);
  });

  it("thins a freehand stroke", () => {
    const pts: [number, number][] = [
      [0, 0],
      [1, 0],
      [7, 0],
      [8, 0],
      [20, 0],
    ];
    expect(thinStroke(pts, 6)).toEqual([
      [0, 0],
      [7, 0],
      [20, 0],
    ]);
  });
});
