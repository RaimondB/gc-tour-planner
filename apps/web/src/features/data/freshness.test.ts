// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  ageDays,
  cacheFreshness,
  cachesStale,
  circleAround,
  labsStale,
} from "./freshness.js";

const now = new Date("2026-12-13T12:00:00Z");
const c = (dataDate: string | null, type = "Traditional") => ({
  type,
  dataDate,
});

describe("cache freshness", () => {
  it("counts days since the data date", () => {
    expect(ageDays("2026-12-13", now)).toBe(0);
    expect(ageDays("2026-12-01", now)).toBe(12);
  });

  it("judges only caches with a date, and not Adventure Labs", () => {
    const f = cacheFreshness(
      [
        c("2026-12-12"),
        c("2026-11-20"),
        c(null),
        c("2026-01-01", "Adventure Lab"),
      ],
      now,
    );
    expect(f).toEqual({ total: 2, stale: 1, oldestDays: 23 });
  });

  it("an area is stale when more than a quarter of its caches are", () => {
    const fresh = Array.from({ length: 3 }, () => c("2026-12-12"));
    expect(cachesStale(cacheFreshness([...fresh, c("2026-11-01")], now))).toBe(
      false,
    );
    expect(
      cachesStale(
        cacheFreshness([...fresh, c("2026-11-01"), c("2026-11-02")], now),
      ),
    ).toBe(true);
    expect(cachesStale(cacheFreshness([], now))).toBe(false);
  });
});

describe("labsStale", () => {
  const cov = (coveredFraction: number, enabled = true) => ({
    enabled,
    coveredFraction,
    lastSyncedAt: null,
    windowDays: 14,
  });
  it("needs three quarters of the area synced recently", () => {
    expect(labsStale(cov(0.8))).toBe(false);
    expect(labsStale(cov(0.5))).toBe(true);
  });
  it("says nothing when sync is off or unknown", () => {
    expect(labsStale(cov(0, false))).toBe(false);
    expect(labsStale(undefined)).toBe(false);
  });
});

describe("circleAround", () => {
  it("centres on the points and reaches the farthest", () => {
    const r = circleAround([
      [5.0, 52.0],
      [5.0, 52.01],
    ])!;
    expect(r.center[0]).toBe(5.0);
    expect(r.center[1]).toBeCloseTo(52.005, 9);
    expect(r.radiusM).toBeGreaterThan(756);
    expect(r.radiusM).toBeLessThan(760);
  });
});
