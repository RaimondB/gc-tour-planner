// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Circle splitting for the Adventure Lab area sync (FR-I22, ADR-0049). A big
 * area is fetched from Lab2Gpx as several smaller circles: smaller requests
 * stay under the adventure limit and finish well within the fetch timeout.
 *
 * Seven circles of half the radius cover a circle — one at the centre, six on
 * a ring at r·√3/2 — which is the tightest cover with seven equal circles.
 * The cover is exact, so each child gets a small margin: it absorbs the flat
 * approximation below and an adventure right on a seam.
 */

/** Child radius = half the parent's, plus this margin. */
const SPLIT_MARGIN = 1.02;

export interface Circle {
  center: [number, number];
  radiusM: number;
}

const M_PER_DEG_LAT = 111_320;

/** Move a point by (east, north) metres — local flat approximation. */
export function offset(
  [lng, lat]: [number, number],
  eastM: number,
  northM: number,
): [number, number] {
  const mPerDegLng = M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
  return [lng + eastM / mPerDegLng, lat + northM / M_PER_DEG_LAT];
}

/** Distance in metres between two points — local flat approximation. */
export function distanceM(a: [number, number], b: [number, number]): number {
  const mPerDegLng =
    M_PER_DEG_LAT * Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
  return Math.hypot((a[0] - b[0]) * mPerDegLng, (a[1] - b[1]) * M_PER_DEG_LAT);
}

/** The seven half-size circles covering `c`: the centre one first. */
export function splitCircle(c: Circle): Circle[] {
  const r = (c.radiusM / 2) * SPLIT_MARGIN;
  const ring = (c.radiusM * Math.sqrt(3)) / 2;
  const out: Circle[] = [{ center: c.center, radiusM: r }];
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3;
    out.push({
      center: offset(c.center, ring * Math.cos(a), ring * Math.sin(a)),
      radiusM: r,
    });
  }
  return out;
}

/**
 * The circles a sync starts from: `target` split until each is at most
 * `maxRadiusM`, ordered nearest the target's centre first (the inner part of
 * the area is covered first if the request ceiling cuts the sync short).
 */
export function initialTiles(target: Circle, maxRadiusM: number): Circle[] {
  let tiles = [target];
  while (tiles[0]!.radiusM > maxRadiusM) tiles = tiles.flatMap(splitCircle);
  return tiles
    .map((t) => ({ t, d: distanceM(t.center, target.center) }))
    .sort((a, b) => a.d - b.d)
    .map(({ t }) => t);
}
