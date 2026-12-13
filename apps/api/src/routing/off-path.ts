// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Geo } from "@gctp/shared";

/**
 * Off-path stretches (ADR-0051). OSRM joins every coordinate to the nearest
 * mapped way and measures only between those join points, so the walk from
 * a cache to the path is missing from its distances and geometry. For a
 * cache in a field that is hundreds of metres, and two such caches can look
 * a few metres apart because both join the same bit of road. These helpers
 * add the missing stretches back, counted as walking and marked so the map
 * can draw them as "no mapped path".
 */

/** Inclusive vertex range `[start, end]` of a leg geometry with no mapped way. */
export type OffPathRange = [number, number];

/** Walking speed off the network (m/s, ~5 km/h — OSRM's foot speed). */
export const OFF_PATH_MPS = 1.4;
/** Stretches shorter than this are counted but not drawn (rounding noise). */
export const MIN_DRAWN_OFF_PATH_M = 1;

export function haversineMeters(
  [lng1, lat1]: readonly [number, number],
  [lng2, lat2]: readonly [number, number],
): number {
  const r = 6_371_008.8;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(a));
}

/**
 * When two points are closer to each other than to the network (together),
 * the walk is straight across, not via the road. Returns that distance, or
 * null when the network route applies.
 */
function directMeters(
  from: readonly [number, number],
  to: readonly [number, number],
  snapFrom: number,
  snapTo: number,
): number | null {
  const h = haversineMeters(from, to);
  return h <= snapFrom + snapTo ? h : null;
}

/** A network distance plus the off-path stretches at both ends. */
export function cellWithOffPath(
  cell: { meters: number; seconds: number },
  from: readonly [number, number],
  to: readonly [number, number],
  snapFrom: number,
  snapTo: number,
): { meters: number; seconds: number } {
  const direct = directMeters(from, to, snapFrom, snapTo);
  if (direct !== null)
    return { meters: direct, seconds: direct / OFF_PATH_MPS };
  const off = snapFrom + snapTo;
  return {
    meters: cell.meters + off,
    seconds: cell.seconds + off / OFF_PATH_MPS,
  };
}

/**
 * A routed leg extended from the network join points to the real endpoints.
 * `allowDirect` is false for multi-waypoint routes, whose middle points
 * shape the route and must be passed.
 */
export function legWithOffPath(
  leg: { meters: number; seconds: number; geometry: Geo.GeoJsonLineString },
  from: [number, number],
  to: [number, number],
  snapFrom: number,
  snapTo: number,
  allowDirect = true,
): {
  meters: number;
  seconds: number;
  geometry: Geo.GeoJsonLineString;
  offPath?: OffPathRange[];
} {
  const direct = allowDirect ? directMeters(from, to, snapFrom, snapTo) : null;
  if (direct !== null) {
    return {
      meters: direct,
      seconds: direct / OFF_PATH_MPS,
      geometry: { type: "LineString", coordinates: [from, to] },
      offPath: [[0, 1]],
    };
  }
  const coords: [number, number][] = [...leg.geometry.coordinates];
  const offPath: OffPathRange[] = [];
  if (snapFrom >= MIN_DRAWN_OFF_PATH_M) {
    coords.unshift(from);
    offPath.push([0, 1]);
  }
  if (snapTo >= MIN_DRAWN_OFF_PATH_M) {
    coords.push(to);
    offPath.push([coords.length - 2, coords.length - 1]);
  }
  const off = snapFrom + snapTo;
  return {
    meters: leg.meters + off,
    seconds: leg.seconds + off / OFF_PATH_MPS,
    geometry: { type: "LineString", coordinates: coords },
    ...(offPath.length > 0 ? { offPath } : {}),
  };
}
