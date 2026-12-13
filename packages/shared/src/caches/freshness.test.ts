// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  CACHE_FRESH_DAYS,
  FreshnessGridQuery,
  STALE_SHARE,
  ageDays,
  freshnessBand,
  h3ResolutionForZoom,
  p75AgeDays,
} from "./freshness.js";

describe("p75AgeDays", () => {
  it("is the nearest-rank 75th percentile", () => {
    expect(p75AgeDays([])).toBe(0);
    expect(p75AgeDays([5])).toBe(5);
    expect(p75AgeDays([1, 2, 3, 4])).toBe(3);
    expect(p75AgeDays([40, 1, 2, 3, 4])).toBe(4);
  });

  it("crosses the fresh limit exactly when the area rule calls the set stale", () => {
    for (let n = 1; n <= 40; n++) {
      for (let staleCount = 0; staleCount <= n; staleCount++) {
        const ages = [
          ...Array(staleCount).fill(CACHE_FRESH_DAYS + 1),
          ...Array(n - staleCount).fill(0),
        ];
        const ruleStale = staleCount / n > STALE_SHARE;
        expect(
          p75AgeDays(ages) > CACHE_FRESH_DAYS,
          `n=${n} stale=${staleCount}`,
        ).toBe(ruleStale);
      }
    }
  });
});

describe("freshnessBand", () => {
  it("bands at 7, 30 and 90 days", () => {
    expect(freshnessBand(0)).toBe("fresh");
    expect(freshnessBand(7)).toBe("fresh");
    expect(freshnessBand(8)).toBe("aging");
    expect(freshnessBand(30)).toBe("aging");
    expect(freshnessBand(31)).toBe("old");
    expect(freshnessBand(90)).toBe("old");
    expect(freshnessBand(91)).toBe("very-old");
  });
});

describe("ageDays", () => {
  it("counts whole days and never goes negative", () => {
    const now = new Date("2026-12-13T10:00:00Z");
    expect(ageDays("2026-12-13", now)).toBe(0);
    expect(ageDays("2026-12-05", now)).toBe(8);
    expect(ageDays("2026-12-14", now)).toBe(0);
  });
});

describe("h3ResolutionForZoom", () => {
  it("gets finer as you zoom in, within 4–9", () => {
    const zooms = [5, 6.9, 7, 8.3, 8.4, 9.7, 9.8, 11.1, 11.2, 12.5, 12.6, 18];
    const res = zooms.map(h3ResolutionForZoom);
    expect(res).toEqual([4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9]);
  });
});

describe("FreshnessGridQuery", () => {
  it("coerces query strings and rejects an inverted bbox or a resolution out of range", () => {
    expect(
      FreshnessGridQuery.parse({
        west: "5",
        south: "51",
        east: "6",
        north: "52",
        res: "7",
      }),
    ).toEqual({ west: 5, south: 51, east: 6, north: 52, res: 7 });
    expect(
      FreshnessGridQuery.safeParse({
        west: 6,
        south: 51,
        east: 5,
        north: 52,
        res: 7,
      }).success,
    ).toBe(false);
    expect(
      FreshnessGridQuery.safeParse({
        west: 5,
        south: 51,
        east: 6,
        north: 52,
        res: 10,
      }).success,
    ).toBe(false);
  });
});
