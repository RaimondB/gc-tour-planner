// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { GeoJsonLineString, LngLat } from "../geo/index.js";
import type { OffPathRanges } from "./plan-result.js";

/**
 * Helpers for the off-path stretches of a tour (ADR-0051): parts of the
 * route that follow no mapped way, drawn dotted.
 */

/** A run of consecutive vertices, on a mapped way or not. */
export interface RoutePiece {
  coordinates: LngLat[];
  offPath: boolean;
}

/**
 * Cut a line into on-path and off-path pieces. Neighbouring pieces share
 * their junction vertex so the drawn line stays continuous. Ranges outside
 * the line are ignored.
 */
export function splitByOffPath(
  coordinates: readonly LngLat[],
  ranges: OffPathRanges | undefined,
): RoutePiece[] {
  const n = coordinates.length;
  if (n < 2) return [];
  // offSeg[i] = segment i → i+1 has no mapped way.
  const offSeg = new Array<boolean>(n - 1).fill(false);
  for (const [a, b] of ranges ?? []) {
    for (let i = Math.max(0, a); i < Math.min(b, n - 1); i += 1)
      offSeg[i] = true;
  }
  const pieces: RoutePiece[] = [];
  let start = 0;
  for (let i = 1; i <= n - 1; i += 1) {
    if (i === n - 1 || offSeg[i] !== offSeg[start]) {
      pieces.push({
        coordinates: coordinates.slice(start, i + 1) as LngLat[],
        offPath: offSeg[start]!,
      });
      start = i;
    }
  }
  return pieces;
}

/**
 * The legs' off-path ranges re-indexed onto the tour polyline, which joins
 * the leg geometries dropping a vertex equal to the one before it. Returns
 * undefined when the polyline isn't that join (e.g. an older plan), so the
 * caller draws it all solid rather than dotting the wrong stretch.
 */
export function polylineOffPath(
  legs: readonly { geometry: GeoJsonLineString; offPath?: OffPathRanges }[],
  polyline: GeoJsonLineString,
): OffPathRanges | undefined {
  const out: OffPathRanges = [];
  let last: LngLat | undefined;
  let count = 0;
  for (const leg of legs) {
    // Polyline index of each of this leg's vertices.
    const at: number[] = [];
    for (const c of leg.geometry.coordinates) {
      if (last && last[0] === c[0] && last[1] === c[1]) {
        at.push(count - 1);
        continue;
      }
      at.push(count);
      count += 1;
      last = c;
    }
    for (const [a, b] of leg.offPath ?? []) {
      const s = at[a];
      const e = at[b];
      if (s !== undefined && e !== undefined && e > s) out.push([s, e]);
    }
  }
  if (count !== polyline.coordinates.length) return undefined;
  return out.length > 0 ? out : undefined;
}

/** Length in metres of the off-path runs at least `minRunM` long. */
export function offPathMeters(
  legs: readonly { geometry: GeoJsonLineString; offPath?: OffPathRanges }[],
  minRunM = 0,
): number {
  let total = 0;
  for (const leg of legs) {
    for (const piece of splitByOffPath(leg.geometry.coordinates, leg.offPath)) {
      if (!piece.offPath) continue;
      let m = 0;
      for (let i = 1; i < piece.coordinates.length; i += 1)
        m += haversine(piece.coordinates[i - 1]!, piece.coordinates[i]!);
      if (m >= minRunM) total += m;
    }
  }
  return total;
}

function haversine([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(a));
}
