// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { RegionRequests } from "@gctp/shared";

const EARTH_R = 6_371_008.8;
const RAD = Math.PI / 180;

/** The request's size is chosen as a diameter, in 10 km steps (FR-R2). */
export const MIN_DIAMETER_KM = 2 * RegionRequests.MIN_RADIUS_KM;
export const MAX_DIAMETER_KM = 2 * RegionRequests.MAX_RADIUS_KM;
export const DIAMETER_STEP_KM = 10;
export const DEFAULT_DIAMETER_KM = 40;

/** A geodesic circle as a closed GeoJSON polygon (`[lon, lat]`). */
export function circlePolygon(
  center: [number, number],
  radiusM: number,
  points = 64,
): GeoJSON.Polygon {
  const [lon, lat] = center;
  const d = radiusM / EARTH_R;
  const φ1 = lat * RAD;
  const λ1 = lon * RAD;
  const ring: [number, number][] = [];
  for (let k = 0; k <= points; k++) {
    const θ = (2 * Math.PI * (k % points)) / points;
    const φ2 = Math.asin(
      Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(θ),
    );
    const λ2 =
      λ1 +
      Math.atan2(
        Math.sin(θ) * Math.sin(d) * Math.cos(φ1),
        Math.cos(d) - Math.sin(φ1) * Math.sin(φ2),
      );
    ring.push([λ2 / RAD, φ2 / RAD]);
  }
  return { type: "Polygon", coordinates: [ring] };
}

/** Clamp a diameter to the allowed range. */
export function clampDiameterKm(km: number): number {
  return Math.min(MAX_DIAMETER_KM, Math.max(MIN_DIAMETER_KM, km));
}

/** Demand shading band for a count of people. */
export function demandBand(count: number): "1" | "2-4" | "5+" {
  return count >= 5 ? "5+" : count >= 2 ? "2-4" : "1";
}
