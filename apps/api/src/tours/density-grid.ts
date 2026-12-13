// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Tours } from "@gctp/shared";
import {
  UNITS,
  cellToBoundary,
  cellToLatLng,
  cellToParent,
  getHexagonEdgeLengthAvg,
  gridDisk,
  latLngToCell,
} from "h3-js";
import { type Bbox, fetchBboxFor } from "../caches/freshness-grid.js";

/**
 * Cache-density overlay (ADR-0050): how many caches a short walk around each
 * spot reaches, on H3 hexagons.
 *
 * 1. Bin the pool into base-resolution cells (`latLngToCell`).
 * 2. Neighbourhood count: every cell gets the sum over its `gridDisk` ring —
 *    computed by spreading each occupied cell's count over its disk, so cells
 *    next to caches get a value too and hotspots read as patches.
 * 3. Coarser display resolutions take the MAX over their children
 *    (`cellToParent`): the best patch inside, so a hotspot isn't averaged
 *    away when zoomed out.
 */

/**
 * The bbox to fetch the pool from for `view` at display `res`: every drawn
 * cell's children, their neighbour rings, and those rings' points.
 */
export function densityFetchBbox(view: Bbox, res: number): Bbox {
  const baseEdgeM = getHexagonEdgeLengthAvg(Tours.DENSITY_BASE_RES, UNITS.m);
  return fetchBboxFor(view, res, (2 * Tours.DENSITY_RING + 1) * baseEdgeM);
}

export function buildDensityGrid(
  points: readonly { lng: number; lat: number }[],
  view: Bbox,
  res: number,
): Tours.DensityGrid {
  const base = Tours.DENSITY_BASE_RES;
  const counts = new Map<string, number>();
  for (const p of points) {
    const c = latLngToCell(p.lat, p.lng, base);
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }

  const reach = new Map<string, number>();
  for (const [cell, n] of counts) {
    for (const d of gridDisk(cell, Tours.DENSITY_RING)) {
      reach.set(d, (reach.get(d) ?? 0) + n);
    }
  }

  let display = reach;
  if (res < base) {
    display = new Map();
    for (const [cell, n] of reach) {
      const parent = cellToParent(cell, res);
      if (n > (display.get(parent) ?? 0)) display.set(parent, n);
    }
  }

  // Keep cells that can touch the view: centre within one edge of it (the
  // fetch bbox is wider, so these are complete).
  const keep = fetchBboxFor(view, res);
  const west = (view.west + keep.west) / 2;
  const south = (view.south + keep.south) / 2;
  const east = (view.east + keep.east) / 2;
  const north = (view.north + keep.north) / 2;

  const cells: Tours.DensityCell[] = [];
  for (const [h3, count] of display) {
    const band = Tours.densityBand(count);
    if (!band) continue;
    const [lat, lng] = cellToLatLng(h3);
    if (lng < west || lng > east || lat < south || lat > north) continue;
    cells.push({
      h3,
      boundary: cellToBoundary(h3, true) as [number, number][],
      count,
      band,
    });
  }
  cells.sort((a, b) => (a.h3 < b.h3 ? -1 : a.h3 > b.h3 ? 1 : 0));
  return { res, cells };
}
