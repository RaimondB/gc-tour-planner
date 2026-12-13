// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  AL_COVERED_ENOUGH,
  type AdventureLabCoverage,
} from "@gctp/shared/adventure-labs";
import { CACHE_FRESH_DAYS, STALE_SHARE, ageDays } from "@gctp/shared/caches";

/**
 * Data freshness of the area being planned (FR-I22, ADR-0049). Pure: the
 * caller picks "the area" (search circle, chosen cluster or drawn area).
 */

export { CACHE_FRESH_DAYS, STALE_SHARE, ageDays };

export interface CacheFreshness {
  /** Caches with a known data date (Adventure Lab stages excluded). */
  total: number;
  /** Of those, older than {@link CACHE_FRESH_DAYS}. */
  stale: number;
  /** Age in days of the oldest. */
  oldestDays: number;
}

/**
 * How current the caches are. Adventure Lab stages are judged by sync
 * coverage instead (their dates don't move on an unchanged sync). Null when
 * no cache has a date.
 */
export function cacheFreshness(
  caches: readonly { type: string; dataDate?: string | null }[],
  now: Date,
): CacheFreshness | null {
  let total = 0;
  let stale = 0;
  let oldestDays = 0;
  for (const c of caches) {
    if (c.type === "Adventure Lab" || !c.dataDate) continue;
    const age = ageDays(c.dataDate, now);
    total++;
    if (age > CACHE_FRESH_DAYS) stale++;
    oldestDays = Math.max(oldestDays, age);
  }
  return total === 0 ? null : { total, stale, oldestDays };
}

export function cachesStale(f: CacheFreshness | null): boolean {
  return f !== null && f.stale / f.total > STALE_SHARE;
}

/** Labs need an update here: sync is on, and too little of the area is covered. */
export function labsStale(c: AdventureLabCoverage | null | undefined): boolean {
  return !!c && c.enabled && c.coveredFraction < AL_COVERED_ENOUGH;
}

const M_PER_DEG = 111_320;

/** A circle around a set of points: their centroid, out to the farthest + a margin. */
export function circleAround(
  points: readonly [number, number][],
  marginM = 200,
): { center: [number, number]; radiusM: number } | null {
  if (points.length === 0) return null;
  const lng = points.reduce((s, p) => s + p[0], 0) / points.length;
  const lat = points.reduce((s, p) => s + p[1], 0) / points.length;
  const k = Math.cos((lat * Math.PI) / 180);
  let r = 0;
  for (const [x, y] of points)
    r = Math.max(r, Math.hypot((x - lng) * k, y - lat) * M_PER_DEG);
  return { center: [lng, lat], radiusM: Math.round(r + marginM) };
}
