// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  DensityGridInput,
  densityBand,
  densityResolutionForZoom,
} from "./density.js";

describe("densityBand", () => {
  it("draws nothing below 5 and bands at 10, 20 and 40", () => {
    expect(densityBand(4)).toBeNull();
    expect(densityBand(5)).toBe("5-9");
    expect(densityBand(9)).toBe("5-9");
    expect(densityBand(10)).toBe("10-19");
    expect(densityBand(19)).toBe("10-19");
    expect(densityBand(20)).toBe("20-39");
    expect(densityBand(39)).toBe("20-39");
    expect(densityBand(40)).toBe("40+");
  });
});

describe("densityResolutionForZoom", () => {
  it("follows the data-age sizes but never goes finer than the base resolution", () => {
    expect(densityResolutionForZoom(7)).toBe(5);
    expect(densityResolutionForZoom(9)).toBe(6);
    expect(densityResolutionForZoom(10)).toBe(7);
    expect(densityResolutionForZoom(12)).toBe(8);
    expect(densityResolutionForZoom(13)).toBe(8);
    expect(densityResolutionForZoom(16)).toBe(8);
  });
});

describe("DensityGridInput", () => {
  it("defaults to discovery's pool settings and rejects a finer resolution", () => {
    const parsed = DensityGridInput.parse({
      west: 5,
      south: 51,
      east: 6,
      north: 52,
      res: 7,
    });
    expect(parsed).toMatchObject({
      hardFilters: {},
      includeAdventuresInClustering: true,
      excludeSavedTourCaches: true,
    });
    expect(
      DensityGridInput.safeParse({
        west: 5,
        south: 51,
        east: 6,
        north: 52,
        res: 9,
      }).success,
    ).toBe(false);
  });
});
