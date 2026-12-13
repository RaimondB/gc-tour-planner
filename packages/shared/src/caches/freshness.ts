// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from "zod";
import { LngLat } from "../geo/index.js";

/**
 * Cache-data freshness (FR-I22, ADR-0049): one rule shared by the area
 * notice in the web app and the data-age map overlay the API aggregates.
 */

/** Cache data older than this many days counts as not updated. */
export const CACHE_FRESH_DAYS = 7;
/** An area is stale when more than this share of its caches is. */
export const STALE_SHARE = 0.25;

const DAY_MS = 86_400_000;

/** Whole days from `date` (`YYYY-MM-DD` or ISO) to `now`. */
export function ageDays(date: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - Date.parse(date)) / DAY_MS));
}

/**
 * The age that 75% of the caches are at most (nearest-rank percentile).
 * Chosen so it agrees exactly with the area rule: a set is stale (more than
 * {@link STALE_SHARE} older than {@link CACHE_FRESH_DAYS}) iff this exceeds
 * {@link CACHE_FRESH_DAYS}.
 */
export function p75AgeDays(ages: readonly number[]): number {
  if (ages.length === 0) return 0;
  const sorted = [...ages].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * (1 - STALE_SHARE)) - 1]!;
}

/** Upper bounds (days, inclusive) of the overlay's bands; above the last is "very-old". */
export const FRESHNESS_BAND_DAYS = {
  fresh: CACHE_FRESH_DAYS,
  aging: 30,
  old: 90,
} as const;

export const FreshnessBand = z.enum(["fresh", "aging", "old", "very-old"]);
export type FreshnessBand = z.infer<typeof FreshnessBand>;

export function freshnessBand(p75: number): FreshnessBand {
  if (p75 <= FRESHNESS_BAND_DAYS.fresh) return "fresh";
  if (p75 <= FRESHNESS_BAND_DAYS.aging) return "aging";
  if (p75 <= FRESHNESS_BAND_DAYS.old) return "old";
  return "very-old";
}

/** Coarsest and finest H3 resolutions the overlay uses. */
export const FRESHNESS_MIN_RES = 4;
export const FRESHNESS_MAX_RES = 9;
/** Below this zoom the overlay is off: a continent of hexagons tells nothing. */
export const FRESHNESS_MIN_ZOOM = 5;

/**
 * H3 resolution for a map zoom, keeping a hexagon about 45–115 px across on
 * screen. Each resolution step is ~2.65× in size (≈1.4 zoom levels); the
 * thresholds are where a resolution's average hexagon reaches 45 px at 52°N
 * on MapLibre's 512 px tiles.
 */
export function h3ResolutionForZoom(zoom: number): number {
  if (zoom < 7) return 4;
  if (zoom < 8.4) return 5;
  if (zoom < 9.8) return 6;
  if (zoom < 11.2) return 7;
  if (zoom < 12.6) return 8;
  return FRESHNESS_MAX_RES;
}

/** GET /caches/freshness-grid query: the visible bbox and an H3 resolution. */
export const FreshnessGridQuery = z
  .object({
    west: z.coerce.number().min(-180).max(180),
    south: z.coerce.number().min(-90).max(90),
    east: z.coerce.number().min(-180).max(180),
    north: z.coerce.number().min(-90).max(90),
    res: z.coerce.number().int().min(FRESHNESS_MIN_RES).max(FRESHNESS_MAX_RES),
  })
  .refine((q) => q.west < q.east && q.south < q.north, {
    message: "bbox must have west < east and south < north",
  });
export type FreshnessGridQuery = z.infer<typeof FreshnessGridQuery>;

export const FreshnessCell = z.object({
  /** H3 cell index. */
  h3: z.string(),
  /** Closed outline, `[lng, lat]` pairs. */
  boundary: z.array(LngLat),
  /** Caches counted (no Adventure Lab stages, archived, disabled or found). */
  count: z.number().int(),
  /** Of those, older than {@link CACHE_FRESH_DAYS}. */
  stale: z.number().int(),
  p75AgeDays: z.number().int(),
  /** Oldest data date in the cell, `YYYY-MM-DD`. */
  oldestDate: z.string(),
  band: FreshnessBand,
});
export type FreshnessCell = z.infer<typeof FreshnessCell>;

export const FreshnessGrid = z.object({
  res: z.number().int(),
  cells: z.array(FreshnessCell),
});
export type FreshnessGrid = z.infer<typeof FreshnessGrid>;
