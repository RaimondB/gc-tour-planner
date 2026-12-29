// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  metersPerDegreeLat,
  metersPerDegreeLng,
  type BoundingBox,
} from "@gctp/shared/geo";
import type { StoredPlan } from "@gctp/shared/tours";

/** The map is saved this far around the tour. */
const MARGIN_M = 1_000;

/** OpenFreeMap has no more detail than this; closer by, it is drawn larger. */
export const MAX_ZOOM = 14;
/** Further out, a tour is a dot, and the tiles are the heaviest. */
export const MIN_ZOOM = 6;

export type MappedPlan = Pick<StoredPlan, "polyline" | "parking" | "caches">;

/** The smallest area with the whole tour: its route, parking and caches. */
export function tourArea(plan: MappedPlan): BoundingBox {
  const area: BoundingBox = {
    minLng: Infinity,
    minLat: Infinity,
    maxLng: -Infinity,
    maxLat: -Infinity,
  };
  for (const [lng, lat] of [
    ...plan.polyline.coordinates,
    plan.parking.point.coordinates,
    ...plan.caches.map((c) => c.location.coordinates),
  ] as [number, number][]) {
    area.minLng = Math.min(area.minLng, lng);
    area.minLat = Math.min(area.minLat, lat);
    area.maxLng = Math.max(area.maxLng, lng);
    area.maxLat = Math.max(area.maxLat, lat);
  }
  return area;
}

export function withMargin(area: BoundingBox): BoundingBox {
  const lat = MARGIN_M / metersPerDegreeLat(area.maxLat);
  const lng =
    MARGIN_M /
    metersPerDegreeLng(Math.max(Math.abs(area.maxLat), Math.abs(area.minLat)));
  return {
    minLng: area.minLng - lng,
    minLat: area.minLat - lat,
    maxLng: area.maxLng + lng,
    maxLat: area.maxLat + lat,
  };
}

export const covers = (outer: BoundingBox, inner: BoundingBox): boolean =>
  outer.minLng <= inner.minLng &&
  outer.minLat <= inner.minLat &&
  outer.maxLng >= inner.maxLng &&
  outer.maxLat >= inner.maxLat;

/** Column of the tile with this longitude (Web Mercator). */
const column = (lng: number, z: number): number =>
  Math.floor(((lng + 180) / 360) * 2 ** z);
/** Row of the tile with this latitude; rows count from the north. */
function row(lat: number, z: number): number {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * 2 ** z);
}

/**
 * The tiles of an area as `z/x/y`, from far out to close by; null when there are
 * more than `max`, without making a list of them first.
 */
export function tilesOf(area: BoundingBox, max: number): string[] | null {
  const levels = [];
  let count = 0;
  for (let z = MIN_ZOOM; z <= MAX_ZOOM; z++) {
    const [left, right] = [column(area.minLng, z), column(area.maxLng, z)];
    const [top, bottom] = [row(area.maxLat, z), row(area.minLat, z)];
    count += (right - left + 1) * (bottom - top + 1);
    levels.push({ z, left, right, top, bottom });
  }
  if (count > max) return null;
  return levels.flatMap(({ z, left, right, top, bottom }) => {
    const tiles = [];
    for (let x = left; x <= right; x++)
      for (let y = top; y <= bottom; y++) tiles.push(`${z}/${x}/${y}`);
    return tiles;
  });
}
