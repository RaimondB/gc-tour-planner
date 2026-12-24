// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Geo } from "@gctp/shared";
import { describe, expect, it } from "vitest";
import {
  type AreaHit,
  mainArea,
  mainPlace,
  type PlaceHit,
  sampleAlongRoute,
} from "./place-label.js";

describe("sampleAlongRoute", () => {
  it("spaces the points equally, however the vertices are spread", () => {
    // 100 vertices in the first tenth, then one long straight.
    const dense = Array.from({ length: 100 }, (_, k): [number, number] => [
      5 + k * 0.00001,
      52,
    ]);
    const points = sampleAlongRoute([...dense, [5.01, 52]], 10);
    expect(points).toHaveLength(10);
    const gaps = points
      .slice(1)
      .map((p, k) => Geo.haversineMeters(points[k]!, p));
    for (const g of gaps) expect(g).toBeCloseTo(gaps[0]!, 3);
    expect(points.filter(([lng]) => lng < 5.001)).toHaveLength(1);
  });

  it("does not count the start of a closed loop twice", () => {
    const loop: [number, number][] = [
      [5, 52],
      [5.01, 52],
      [5, 52],
    ];
    const lngs = sampleAlongRoute(loop, 4).map(([lng]) => lng);
    [5.0025, 5.0075, 5.0075, 5.0025].forEach((lng, k) =>
      expect(lngs[k]).toBeCloseTo(lng, 6),
    );
  });

  it("copes with repeated vertices, a route without length and no route", () => {
    const repeated = sampleAlongRoute(
      [
        [5, 52],
        [5, 52],
        [5.01, 52],
        [5.01, 52],
      ],
      7,
    );
    expect(repeated).toHaveLength(7);
    expect(repeated.flat().every(Number.isFinite)).toBe(true);
    expect(
      sampleAlongRoute(
        [
          [5, 52],
          [5, 52],
        ],
        7,
      ),
    ).toEqual([[5, 52]]);
    expect(sampleAlongRoute([[5, 52]], 7)).toEqual([[5, 52]]);
    expect(sampleAlongRoute([], 7)).toEqual([]);
  });
});

describe("mainArea", () => {
  const hits = (
    name: string,
    polygonId: string,
    area: number,
    ...points: number[]
  ): AreaHit[] => points.map((i) => ({ i, polygonId, name, area }));

  it("needs more than half of the points", () => {
    expect(mainArea(hits("Fernwood", "w1", 1, 1, 2), 4)).toBeNull();
    expect(mainArea(hits("Fernwood", "w1", 1, 1, 2, 3), 4)).toBe("Fernwood");
  });

  it("counts polygons with the same name as one area, each point once", () => {
    const cut = [
      ...hits("Fernwood", "w1", 1, 1, 2),
      ...hits("Fernwood", "w2", 1, 2, 3),
    ];
    expect(mainArea(cut, 4)).toBe("Fernwood");
    expect(mainArea(cut, 6)).toBeNull();
  });

  it("prefers the smaller of two overlapping areas that both qualify", () => {
    const both = [
      ...hits("Great Forest", "r1", 50, 1, 2, 3, 4),
      ...hits("Fernwood", "w1", 2, 1, 2, 3),
    ];
    expect(mainArea(both, 4)).toBe("Fernwood");
    expect(mainArea([...both].reverse(), 4)).toBe("Fernwood");
  });
});

describe("mainPlace", () => {
  const hit = (i: number, name: string, startMeters: number): PlaceHit => ({
    i,
    placeId: name,
    name,
    startMeters,
  });

  it("takes the place with the most points", () => {
    expect(
      mainPlace([
        hit(1, "Elmwick", 100),
        hit(2, "Marketbridge", 5000),
        hit(3, "Marketbridge", 5000),
      ]),
    ).toBe("Marketbridge");
  });

  it("gives a tie to the place nearest the start, in any row order", () => {
    const tie = [hit(1, "Marketbridge", 900), hit(2, "Elmwick", 300)];
    expect(mainPlace(tie)).toBe("Elmwick");
    expect(mainPlace([...tie].reverse())).toBe("Elmwick");
  });

  it("is null without places", () => {
    expect(mainPlace([])).toBeNull();
  });
});
