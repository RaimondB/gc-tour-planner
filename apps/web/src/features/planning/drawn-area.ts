// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * A drawn area (lasso) used as a candidate cluster (ADR-0048): which caches
 * fall inside it, which of those the planner gets, and the cache query that
 * covers it. Pure geometry on WGS84 lng/lat with a local equirectangular
 * plane — areas are a few km across.
 */

export type LngLat = [number, number];
/** Closed implicitly: the last vertex connects back to the first. */
export type Ring = LngLat[];

const EARTH_R = 6_371_000;
const RAD = Math.PI / 180;

/** Ray casting; points on an edge may fall either way. */
export function pointInRing([x, y]: LngLat, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}

/** Area centroid of the ring (vertex average when it's degenerate). */
export function ringCentroid(ring: Ring): LngLat {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    const f = xj * yi - xi * yj;
    a += f;
    cx += (xj + xi) * f;
    cy += (yj + yi) * f;
  }
  if (Math.abs(a) < 1e-12) {
    const n = ring.length || 1;
    return [
      ring.reduce((s, p) => s + p[0], 0) / n,
      ring.reduce((s, p) => s + p[1], 0) / n,
    ];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

/** Metres between two points on the local plane around `a`. */
export function metresBetween(a: LngLat, b: LngLat): number {
  const dx = (b[0] - a[0]) * RAD * Math.cos(a[1] * RAD) * EARTH_R;
  const dy = (b[1] - a[1]) * RAD * EARTH_R;
  return Math.hypot(dx, dy);
}

/** Smallest search circle (around the centroid) that covers the ring. */
export function ringSearchCircle(ring: Ring): {
  center: LngLat;
  radiusM: number;
} {
  const center = ringCentroid(ring);
  const far = Math.max(0, ...ring.map((p) => metresBetween(center, p)));
  return {
    center,
    radiusM: Math.min(50_000, Math.max(200, Math.ceil(far + 50))),
  };
}

/** Square metres enclosed (shoelace on the local plane). */
export function ringAreaM2(ring: Ring): number {
  if (ring.length < 3) return 0;
  const o = ring[0]!;
  const pts = ring.map((p) => [
    (p[0] - o[0]) * RAD * Math.cos(o[1] * RAD) * EARTH_R,
    (p[1] - o[1]) * RAD * EARTH_R,
  ]);
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++)
    a += pts[j]![0]! * pts[i]![1]! - pts[i]![0]! * pts[j]![1]!;
  return Math.abs(a) / 2;
}

/**
 * Drop points closer than `minPx` to the last kept one (screen pixels), so a
 * freehand stroke stays a small ring. Points are [x, y].
 */
export function thinStroke(
  points: readonly [number, number][],
  minPx = 6,
): [number, number][] {
  const out: [number, number][] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= minPx)
      out.push(p);
  }
  return out;
}

export interface AreaCandidate {
  /** What the planner gets: up to `max` caches, nearest the area's centre. */
  ids: number[];
  /** Caches inside the area that match the filters. */
  inside: number;
  /** Of those, left out because they're in a saved tour. */
  leftOutSaved: number;
  /** Left out over the planner's cap (the farthest from the centre). */
  capped: number;
}

/**
 * The candidate a drawn area stands for: the caches inside it (already
 * filtered like the map), minus saved-tour caches when the profile skips them
 * (ADR-0038), capped at the planner's limit by distance to the centre.
 */
export function areaCandidate(
  ring: Ring,
  caches: readonly { id: number; location: { coordinates: number[] } }[],
  opts: { skipIds?: ReadonlySet<number>; max: number },
): AreaCandidate {
  const center = ringCentroid(ring);
  const seen = new Set<number>();
  const inside: { id: number; d: number }[] = [];
  let leftOutSaved = 0;
  for (const c of caches) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const p: LngLat = [c.location.coordinates[0]!, c.location.coordinates[1]!];
    if (!pointInRing(p, ring)) continue;
    if (opts.skipIds?.has(c.id)) {
      leftOutSaved += 1;
      continue;
    }
    inside.push({ id: c.id, d: metresBetween(center, p) });
  }
  inside.sort((a, b) => a.d - b.d || a.id - b.id);
  const kept = inside.slice(0, opts.max);
  return {
    ids: kept.map((k) => k.id),
    inside: inside.length + leftOutSaved,
    leftOutSaved,
    capped: inside.length - kept.length,
  };
}
