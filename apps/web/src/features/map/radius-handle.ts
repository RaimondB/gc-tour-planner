// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Geometry for the search circle's radius handle (Find step): where the handle
 * sits, which radius a pointer position means, and how it snaps. Matches the
 * circle drawn by RadiusLayer (WGS84 radius, local equirectangular offsets).
 */

const EARTH_R = 6_378_137;
const RAD = Math.PI / 180;

/** Profile limits for the search radius (RouteProfileSearch). */
export const MIN_RADIUS_M = 500;
export const MAX_RADIUS_M = 50_000;

/** The handle's position: due east of the centre, on the circle. */
export function handlePosition(
  center: [number, number],
  radiusM: number,
): [number, number] {
  const [lng, lat] = center;
  return [lng + radiusM / EARTH_R / RAD / Math.cos(lat * RAD), lat];
}

/** Distance (m) from the centre to a point, on the same local plane. */
export function radiusFromPoint(
  center: [number, number],
  point: [number, number],
): number {
  const dx = (point[0] - center[0]) * RAD * EARTH_R * Math.cos(center[1] * RAD);
  const dy = (point[1] - center[1]) * RAD * EARTH_R;
  return Math.hypot(dx, dy);
}

/** Snap to 100 m below 2 km, 500 m up to 10 km, 1 km above; clamp to limits. */
export function snapRadius(m: number): number {
  const step = m < 2_000 ? 100 : m < 10_000 ? 500 : 1_000;
  return Math.min(
    MAX_RADIUS_M,
    Math.max(MIN_RADIUS_M, Math.round(m / step) * step),
  );
}

/** "800 m", "3.5 km", "12 km". */
export function radiusLabel(m: number): string {
  if (m < 1_000) return `${m} m`;
  const km = m / 1_000;
  return `${Number.isInteger(km) ? km : km.toFixed(1)} km`;
}
