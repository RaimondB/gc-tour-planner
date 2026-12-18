// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  circlePolygon,
  clampDiameterKm,
  demandBand,
  MAX_DIAMETER_KM,
} from "./request-circle.js";

describe("request circle (FR-R2)", () => {
  it("draws a closed ring at the radius", () => {
    const ring = circlePolygon([5, 52], 20_000).coordinates[0]!;
    expect(ring[0]).toEqual(ring.at(-1));
    const [lon, lat] = ring[16]!; // due east
    const km = (lon - 5) * 111.2 * Math.cos((52 * Math.PI) / 180);
    expect(km).toBeCloseTo(20, 0);
    expect(lat).toBeCloseTo(52, 1);
  });

  it("keeps a request at most 100 km across", () => {
    expect(MAX_DIAMETER_KM).toBe(100);
    expect(clampDiameterKm(250)).toBe(100);
    expect(clampDiameterKm(2)).toBe(10);
  });

  it("bands demand by how many people ask", () => {
    expect([1, 2, 4, 5, 30].map(demandBand)).toEqual([
      "1",
      "2-4",
      "2-4",
      "5+",
      "5+",
    ]);
  });
});
