// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from "zod";
import { FRESHNESS_MIN_RES, h3ResolutionForZoom } from "../caches/freshness.js";
import { LngLat } from "../geo/index.js";
import { HardFilters } from "./plan-input.js";

/**
 * Cache-density map overlay (ADR-0050, FR-M17): where a short walk reaches
 * many caches — the same pool cluster discovery would use — on H3 hexagons.
 */

/** Resolution the neighbourhood counts are made at (~0.9 km hexagons). */
export const DENSITY_BASE_RES = 8;
/** `gridDisk` ring: a cell plus its 6 neighbours, a patch ~2.8 km across. */
export const DENSITY_RING = 1;
/** Patches reaching fewer caches than this aren't drawn. */
export const DENSITY_MIN_COUNT = 5;
/** Below this zoom the overlay is off. */
export const DENSITY_MIN_ZOOM = 7;

export const DensityBand = z.enum(["5-9", "10-19", "20-39", "40+"]);
export type DensityBand = z.infer<typeof DensityBand>;

export function densityBand(count: number): DensityBand | null {
  if (count < DENSITY_MIN_COUNT) return null;
  if (count < 10) return "5-9";
  if (count < 20) return "10-19";
  if (count < 40) return "20-39";
  return "40+";
}

/** Display resolution for a zoom: the data-age sizes, never finer than the base. */
export function densityResolutionForZoom(zoom: number): number {
  return Math.min(DENSITY_BASE_RES, h3ResolutionForZoom(zoom));
}

/** POST /tours/density-grid: the view, a display resolution, and discovery's pool settings. */
export const DensityGridInput = z
  .object({
    west: z.number().min(-180).max(180),
    south: z.number().min(-90).max(90),
    east: z.number().min(-180).max(180),
    north: z.number().min(-90).max(90),
    res: z.number().int().min(FRESHNESS_MIN_RES).max(DENSITY_BASE_RES),
    hardFilters: HardFilters.default({}),
    includeAdventuresInClustering: z.boolean().default(true),
    excludeSavedTourCaches: z.boolean().default(true),
  })
  .refine((q) => q.west < q.east && q.south < q.north, {
    message: "bbox must have west < east and south < north",
  });
export type DensityGridInput = z.input<typeof DensityGridInput>;

export const DensityCell = z.object({
  h3: z.string(),
  /** Closed outline, `[lng, lat]` pairs. */
  boundary: z.array(LngLat),
  /**
   * Caches within the best walk-sized patch in this hexagon: at the base
   * resolution the cell plus its neighbours; coarser, the highest of its
   * children. An Adventure Lab counts once.
   */
  count: z.number().int(),
  band: DensityBand,
});
export type DensityCell = z.infer<typeof DensityCell>;

export const DensityGrid = z.object({
  res: z.number().int(),
  cells: z.array(DensityCell),
});
export type DensityGrid = z.infer<typeof DensityGrid>;
