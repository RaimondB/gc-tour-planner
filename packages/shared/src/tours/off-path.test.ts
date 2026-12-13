// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { LngLat } from "../geo/index.js";
import { offPathMeters, polylineOffPath, splitByOffPath } from "./off-path.js";

const line = (coordinates: LngLat[]) => ({
  type: "LineString" as const,
  coordinates,
});
const P: LngLat[] = [
  [5.03, 52.0],
  [5.031, 52.0],
  [5.032, 52.0],
  [5.033, 52.0],
  [5.034, 52.0],
];

describe("splitByOffPath", () => {
  it("returns one solid piece when nothing is off-path", () => {
    expect(splitByOffPath(P, undefined)).toEqual([
      { coordinates: P, offPath: false },
    ]);
  });

  it("cuts at the range ends and shares the junction vertex", () => {
    expect(
      splitByOffPath(P, [
        [0, 1],
        [3, 4],
      ]),
    ).toEqual([
      { coordinates: [P[0], P[1]], offPath: true },
      { coordinates: [P[1], P[2], P[3]], offPath: false },
      { coordinates: [P[3], P[4]], offPath: true },
    ]);
  });

  it("ignores ranges past the end of the line", () => {
    expect(splitByOffPath(P.slice(0, 2), [[1, 5]])).toEqual([
      { coordinates: [P[0], P[1]], offPath: false },
    ]);
  });
});

describe("polylineOffPath", () => {
  it("re-indexes leg ranges onto the joined polyline", () => {
    // Leg 1: P0..P2, its last segment off-path; leg 2: P2..P4, its first.
    const legs = [
      {
        geometry: line([P[0]!, P[1]!, P[2]!]),
        offPath: [[1, 2]] as [number, number][],
      },
      {
        geometry: line([P[2]!, P[3]!, P[4]!]),
        offPath: [[0, 1]] as [number, number][],
      },
    ];
    expect(polylineOffPath(legs, line(P))).toEqual([
      [1, 2],
      [2, 3],
    ]);
  });

  it("gives up when the polyline isn't the join of the legs", () => {
    const legs = [
      {
        geometry: line([P[0]!, P[1]!]),
        offPath: [[0, 1]] as [number, number][],
      },
    ];
    expect(polylineOffPath(legs, line(P))).toBeUndefined();
  });
});

describe("offPathMeters", () => {
  it("adds the off-path runs, skipping ones shorter than the minimum", () => {
    // P0→P1 and P3→P4 are ~69 m each at this latitude.
    const legs = [
      {
        geometry: line(P),
        offPath: [
          [0, 1],
          [3, 4],
        ] as [number, number][],
      },
    ];
    expect(offPathMeters(legs)).toBeGreaterThan(130);
    expect(offPathMeters(legs, 100)).toBe(0);
  });
});
