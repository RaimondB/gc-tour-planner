// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Geo } from "@gctp/shared";

type LngLat = readonly [number, number];

/** A named park/forest polygon that contains sample point `i`. */
export interface AreaHit {
  i: number;
  polygonId: string;
  name: string;
  /** Any unit; only compared. */
  area: number;
}

/** The place sample point `i` is closest to. */
export interface PlaceHit {
  i: number;
  placeId: string;
  name: string;
  /** Metres from the route's start to the place. */
  startMeters: number;
}

/**
 * `count` points at equal distances along the route. Its own vertices are
 * unevenly spaced (dense in bends, sparse on straights), so counting those
 * would favour winding stretches. Each point is the middle of an equal part:
 * on a closed loop the start would otherwise count twice. A route without
 * length gives its one position.
 */
export function sampleAlongRoute(
  route: readonly LngLat[],
  count: number,
): [number, number][] {
  const first = route[0];
  if (!first) return [];
  const lengths = route
    .slice(1)
    .map((p, k) => Geo.haversineMeters(route[k]!, p));
  const total = lengths.reduce((sum, m) => sum + m, 0);
  if (total === 0) return [[first[0], first[1]]];

  const out: [number, number][] = [];
  let k = 0;
  let before = 0;
  for (let n = 0; n < count; n++) {
    const target = ((n + 0.5) / count) * total;
    while (k < lengths.length - 1 && before + lengths[k]! < target)
      before += lengths[k++]!;
    const a = route[k]!;
    const b = route[k + 1]!;
    const t = Math.min(1, (target - before) / lengths[k]!);
    out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
  }
  return out;
}

/**
 * The park/forest that holds more than half of the `total` points, or null.
 * OSM often cuts one forest into several polygons (at roads, say), so those
 * with the same name count as one. When areas overlap and several qualify, the
 * smallest wins: a park in a large forest says more than the forest.
 */
export function mainArea(
  hits: readonly AreaHit[],
  total: number,
): string | null {
  const areas = new Map<
    string,
    { points: Set<number>; polygons: Map<string, number> }
  >();
  for (const h of hits) {
    const a = areas.get(h.name) ?? { points: new Set(), polygons: new Map() };
    a.points.add(h.i);
    a.polygons.set(h.polygonId, h.area);
    areas.set(h.name, a);
  }
  const best = [...areas]
    .filter(([, a]) => a.points.size * 2 > total)
    .map(([name, a]) => ({
      name,
      // Sorted: a float sum depends on its order, and rows come in any order.
      area: [...a.polygons.values()]
        .sort((x, y) => x - y)
        .reduce((sum, x) => sum + x, 0),
    }))
    .sort((a, b) => a.area - b.area || compare(a.name, b.name))[0];
  return best?.name ?? null;
}

/** The place with the most points; a tie goes to the one nearest the start. */
export function mainPlace(hits: readonly PlaceHit[]): string | null {
  const places = new Map<string, { hit: PlaceHit; points: number }>();
  for (const hit of hits) {
    const p = places.get(hit.placeId);
    if (p) p.points++;
    else places.set(hit.placeId, { hit, points: 1 });
  }
  const best = [...places.values()].sort(
    (a, b) =>
      b.points - a.points ||
      a.hit.startMeters - b.hit.startMeters ||
      compare(a.hit.placeId, b.hit.placeId),
  )[0];
  return best?.hit.name ?? null;
}

/** Same order on every machine, unlike `localeCompare`. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
