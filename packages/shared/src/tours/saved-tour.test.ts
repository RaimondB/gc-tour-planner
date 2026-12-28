// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  tourAllFound,
  tourWithFinds,
  type SavedTourDetail,
} from "./saved-tour.js";

const tour = {
  cacheCount: 4,
  walkCount: 0,
  foundCacheIds: [2],
  foundCount: 1,
  stillToFind: 2,
  unavailableCaches: [{ id: 4, status: "archived" }],
  plan: { orderedCacheIds: [1, 2, 3, 4] },
} as unknown as SavedTourDetail;
const numbers = (t: SavedTourDetail) => ({
  found: t.foundCacheIds,
  count: t.foundCount,
  toFind: t.stillToFind,
});

describe("tourWithFinds (FR-W8)", () => {
  it("counts a find, in tour order", () => {
    const after = tourWithFinds(tour, new Map([[1, true]]));
    expect(numbers(after)).toEqual({ found: [1, 2], count: 2, toFind: 1 });
    const all = tourWithFinds(after, new Map([[3, true]]));
    expect(numbers(all)).toEqual({ found: [1, 2, 3], count: 3, toFind: 0 });
    expect(tourAllFound(all)).toBe(true);
  });

  it("counts a cache that is no longer found", () => {
    const after = tourWithFinds(tour, new Map([[2, false]]));
    expect(numbers(after)).toEqual({ found: [], count: 0, toFind: 3 });
  });

  it("an archived cache was never still to find", () => {
    const after = tourWithFinds(tour, new Map([[4, true]]));
    expect(numbers(after)).toEqual({ found: [2, 4], count: 2, toFind: 2 });
  });

  it("is the same object when nothing changes", () => {
    expect(tourWithFinds(tour, new Map())).toBe(tour);
    // Already so, or a cache of another tour.
    const finds = new Map([
      [2, true],
      [1, false],
      [99, true],
    ]);
    expect(tourWithFinds(tour, finds)).toBe(tour);
  });

  it("works for a copy stored before tours had these fields", () => {
    const old = {
      plan: { orderedCacheIds: [1, 2] },
    } as unknown as SavedTourDetail;
    const after = tourWithFinds(old, new Map([[1, true]]));
    expect(numbers(after)).toEqual({ found: [1], count: 1, toFind: 1 });
  });
});
