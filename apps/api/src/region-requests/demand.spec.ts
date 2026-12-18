// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { cellToLatLng, greatCircleDistance, latLngToCell, UNITS } from "h3-js";
import { describe, expect, it } from "vitest";
import { circleCells, circleRing, demandCells } from "./demand.js";

describe("circleRing", () => {
  it("puts every point at the radius from the centre", () => {
    const ring = circleRing(50.9, 4.4, 30_000);
    expect(ring[0]).toEqual(ring.at(-1));
    for (const [lat, lon] of ring) {
      const m = greatCircleDistance([50.9, 4.4], [lat, lon], UNITS.m);
      expect(Math.abs(m - 30_000)).toBeLessThan(1);
    }
  });
});

describe("demand (FR-R3)", () => {
  it("a small circle still counts in its centre's cell", () => {
    expect(circleCells({ lat: 50.9, lon: 4.4, radiusM: 5_000 })).toContain(
      latLngToCell(50.9, 4.4, 4),
    );
  });

  it("a 100 km circle spans several cells, all near it", () => {
    const cells = circleCells({ lat: 50.9, lon: 4.4, radiusM: 50_000 });
    expect(cells.length).toBeGreaterThan(3);
    for (const c of cells) {
      const [lat, lon] = cellToLatLng(c);
      expect(
        greatCircleDistance([50.9, 4.4], [lat, lon], UNITS.km),
      ).toBeLessThan(80);
    }
  });

  it("counts distinct emails: one person's overlapping circles count once", () => {
    const here = latLngToCell(50.9, 4.4, 4);
    const demand = demandCells([
      { email: "a@example.org", lat: 50.9, lon: 4.4, radiusM: 10_000 },
      { email: "A@example.org", lat: 50.91, lon: 4.41, radiusM: 20_000 },
      { email: "b@example.org", lat: 50.9, lon: 4.4, radiusM: 5_000 },
    ]);
    expect(demand.get(here)).toBe(2);
    expect([...demand.keys()].every((k) => typeof k === "string")).toBe(true);
  });
});
