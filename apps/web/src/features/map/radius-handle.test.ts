// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  handlePosition,
  radiusFromPoint,
  radiusLabel,
  snapRadius,
} from "./radius-handle.js";

describe("radius handle geometry", () => {
  it("puts the handle on the circle and reads the same radius back", () => {
    const c: [number, number] = [5.12, 52.09];
    for (const r of [500, 3_500, 20_000]) {
      const h = handlePosition(c, r);
      expect(h[1]).toBe(c[1]);
      expect(radiusFromPoint(c, h)).toBeCloseTo(r, 0);
    }
  });

  it("snaps finer for small circles and clamps to the profile limits", () => {
    expect(snapRadius(1_234)).toBe(1_200);
    expect(snapRadius(3_740)).toBe(3_500);
    expect(snapRadius(12_600)).toBe(13_000);
    expect(snapRadius(120)).toBe(500);
    expect(snapRadius(80_000)).toBe(50_000);
  });

  it("labels the radius", () => {
    expect(radiusLabel(800)).toBe("800 m");
    expect(radiusLabel(3_500)).toBe("3.5 km");
    expect(radiusLabel(12_000)).toBe("12 km");
  });
});
