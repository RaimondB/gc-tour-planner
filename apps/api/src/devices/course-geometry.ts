// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Pure geometry for native course files (FR-D2): a tour's path + caches → the
// course-service contract (ADR-0043 §6): cumulative distances along a thinned
// path, and each cache as a course point at its distance along the route.

export type LngLat = readonly [number, number];

const EARTH_M = 6_371_008.8;
const RAD = Math.PI / 180;

export function haversine(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLng = (b[0] - a[0]) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Distance (m) from p to segment a–b and where it lands (t ∈ [0,1]), on a local plane. */
function project(p: LngLat, a: LngLat, b: LngLat): { d: number; t: number } {
  const kx = Math.cos(a[1] * RAD) * EARTH_M * RAD;
  const ky = EARTH_M * RAD;
  const bx = (b[0] - a[0]) * kx;
  const by = (b[1] - a[1]) * ky;
  const px = (p[0] - a[0]) * kx;
  const py = (p[1] - a[1]) * ky;
  const len2 = bx * bx + by * by;
  const t =
    len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / len2));
  return { d: Math.hypot(px - t * bx, py - t * by), t };
}

/** Douglas–Peucker with a tolerance in metres; keeps first and last point. */
export function simplify(
  path: readonly LngLat[],
  toleranceM: number,
): LngLat[] {
  if (path.length <= 2) return [...path];
  const keep = new Uint8Array(path.length);
  keep[0] = 1;
  keep[path.length - 1] = 1;
  const stack: [number, number][] = [[0, path.length - 1]];
  while (stack.length > 0) {
    const [i, j] = stack.pop()!;
    let worst = -1;
    let worstD = toleranceM;
    for (let k = i + 1; k < j; k++) {
      const d = project(path[k]!, path[i]!, path[j]!).d;
      if (d > worstD) {
        worstD = d;
        worst = k;
      }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([i, worst], [worst, j]);
    }
  }
  return path.filter((_, i) => keep[i] === 1);
}

/**
 * Join the route's sections into one path of at most `maxPoints` (course files
 * cross a phone relay with a small size limit): thin every section with the
 * same tolerance, from 2 m, doubling. Each section keeps its last point, so
 * the spot where the route reaches a cache survives; `ends[i]` is its index
 * in `path`.
 */
export function thinSections(
  sections: readonly (readonly LngLat[])[],
  maxPoints: number,
): { path: LngLat[]; ends: number[] } {
  const join = (tol: number) => {
    const path: LngLat[] = [];
    const ends = sections.map((section) => {
      for (const p of simplify(section, tol)) {
        const last = path[path.length - 1];
        if (last && last[0] === p[0] && last[1] === p[1]) continue;
        path.push(p);
      }
      return path.length - 1;
    });
    return { path, ends };
  };
  let tol = 2;
  let out = join(tol);
  while (out.path.length > maxPoints && tol < 1000) {
    tol *= 2;
    out = join(tol);
  }
  return out;
}

export interface CourseRequest {
  name: string;
  /** `[lng, lat, distanceM]` along the path. */
  points: [number, number, number][];
  coursePoints: { name: string; lng: number; lat: number; distanceM: number }[];
}

/** How close (m) the path must come to a cache to count as "passing" it. */
const PASS_RADIUS_M = 40;

/**
 * Build the course-service request; each cache becomes a course point at its
 * distance along the route. `sections` is the drawn route in order: one per
 * leg, or the whole path as one for a plan without legs.
 *
 * - A stop's `section` is the one that ends at it: the cache sits at that end.
 *   Not at the sum of the legs' metres, because the drawn route also holds
 *   stretches no leg counts: after a group of caches close together the next
 *   leg starts at the group's first member, so the line goes back there.
 * - Without a `section`: walk forward from the previous cache and take the
 *   first close approach (within PASS_RADIUS_M, at its closest), so a loop
 *   that ends back at the start doesn't pull early caches to the end; if the
 *   path never comes that close, the nearest spot on the rest of it.
 */
export function buildCourse(
  name: string,
  sections: readonly (readonly LngLat[])[],
  stops: readonly { code: string; at: LngLat; section?: number }[],
  maxPoints: number,
): CourseRequest {
  const { path, ends } = thinSections(sections, maxPoints);
  let dist = 0;
  const points = path.map((p, i): [number, number, number] => {
    if (i > 0) dist += haversine(path[i - 1]!, p);
    return [p[0], p[1], Math.round(dist * 10) / 10];
  });

  let from = 0;
  const coursePoints = stops.map((s) => {
    let distanceM: number;
    if (s.section !== undefined) {
      from = ends[s.section]!;
      distanceM = points[from]![2];
    } else {
      const hit = firstApproach(points, s.at, from);
      from = hit.segment;
      distanceM = Math.round(hit.along * 10) / 10;
    }
    return { name: s.code, lng: s.at[0], lat: s.at[1], distanceM };
  });
  return { name, points, coursePoints };
}

/** Where along the path (from segment `from` on) the route first passes `at`. */
function firstApproach(
  points: readonly [number, number, number][],
  at: LngLat,
  from: number,
): { segment: number; along: number } {
  const seg = (i: number) => {
    const a = points[i]!;
    const b = points[i + 1]!;
    const { d, t } = project(at, [a[0], a[1]], [b[0], b[1]]);
    return { d, along: a[2] + t * (b[2] - a[2]) };
  };
  if (points.length < 2) return { segment: 0, along: 0 };
  let nearest = { segment: from, along: points[from]?.[2] ?? 0 };
  let nearestD = Infinity;
  for (let i = from; i < points.length - 1; i++) {
    const s = seg(i);
    if (s.d <= PASS_RADIUS_M) {
      // Inside the radius: follow this pass down to its closest point.
      let best = { segment: i, along: s.along };
      let bestD = s.d;
      for (let j = i + 1; j < points.length - 1; j++) {
        const sj = seg(j);
        if (sj.d > PASS_RADIUS_M) break;
        if (sj.d < bestD) {
          bestD = sj.d;
          best = { segment: j, along: sj.along };
        }
      }
      return best;
    }
    if (s.d < nearestD) {
      nearestD = s.d;
      nearest = { segment: i, along: s.along };
    }
  }
  return nearest;
}
