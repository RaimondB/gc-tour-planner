// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Caches } from "@gctp/shared";
import {
  UNITS,
  cellToBoundary,
  cellToLatLng,
  getHexagonEdgeLengthAvg,
  latLngToCell,
} from "h3-js";

/**
 * Data-age overlay (FR-I22, ADR-0049 §6): bin caches into H3 cells and
 * colour each by the age 75% of its caches are at most — the same threshold
 * as the area notice, so a cell reads stale exactly where the notice would.
 */

export type Bbox = { west: number; south: number; east: number; north: number };

const M_PER_DEG_LAT = 111_320;

/**
 * The bbox to fetch points from so every cell drawn in `view` is complete: a
 * cell touching the view has its centre within one edge of it, and its
 * points within two. `extraM` widens it for overlays that also need the
 * neighbours of those points.
 */
export function fetchBboxFor(view: Bbox, res: number, extraM = 0): Bbox {
  const padM = 2 * getHexagonEdgeLengthAvg(res, UNITS.m) + extraM;
  const dLat = padM / M_PER_DEG_LAT;
  const midLat = (view.south + view.north) / 2;
  const dLng = dLat / Math.max(0.1, Math.cos((midLat * Math.PI) / 180));
  return {
    west: Math.max(-180, view.west - dLng),
    south: Math.max(-90, view.south - dLat),
    east: Math.min(180, view.east + dLng),
    north: Math.min(90, view.north + dLat),
  };
}

export function buildFreshnessGrid(
  points: readonly { lng: number; lat: number; dataDate: string }[],
  view: Bbox,
  res: number,
  now: Date,
): Caches.FreshnessGrid {
  const byCell = new Map<string, { ages: number[]; oldest: string }>();
  for (const p of points) {
    const h3 = latLngToCell(p.lat, p.lng, res);
    const cell = byCell.get(h3);
    const age = Caches.ageDays(p.dataDate, now);
    if (cell) {
      cell.ages.push(age);
      if (p.dataDate < cell.oldest) cell.oldest = p.dataDate;
    } else {
      byCell.set(h3, { ages: [age], oldest: p.dataDate });
    }
  }

  // Keep cells that can touch the view: centre within one edge of it.
  const keep = fetchBboxFor(view, res);
  const halfPad = {
    west: (view.west + keep.west) / 2,
    south: (view.south + keep.south) / 2,
    east: (view.east + keep.east) / 2,
    north: (view.north + keep.north) / 2,
  };

  const cells: Caches.FreshnessCell[] = [];
  for (const [h3, { ages, oldest }] of byCell) {
    const [lat, lng] = cellToLatLng(h3);
    if (
      lng < halfPad.west ||
      lng > halfPad.east ||
      lat < halfPad.south ||
      lat > halfPad.north
    )
      continue;
    const p75 = Caches.p75AgeDays(ages);
    cells.push({
      h3,
      boundary: cellToBoundary(h3, true) as [number, number][],
      count: ages.length,
      stale: ages.filter((a) => a > Caches.CACHE_FRESH_DAYS).length,
      p75AgeDays: p75,
      oldestDate: oldest,
      band: Caches.freshnessBand(p75),
    });
  }
  cells.sort((a, b) => (a.h3 < b.h3 ? -1 : a.h3 > b.h3 ? 1 : 0));
  return { res, cells };
}
