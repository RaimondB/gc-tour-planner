// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { haversineMeters } from "../geo/projection.js";
import { trackMeters, type TrackPoint } from "./track.js";

/**
 * Version of the statistics below. Stored with every walk's stats, so a later
 * engine (other thresholds, better visit detection) can tell which walks to
 * recompute from their stored points (ADR-0044).
 */
export const STATS_VERSION = 1;

/** Starting values (ADR-0044, settled 2026-12-09); versioned with the stats. */
export const VISIT_RULES = {
  /** Within this distance of a cache counts as being at it. */
  radiusM: 40,
  /** Leaving and coming back within this gap is one visit. */
  mergeGapS: 5 * 60,
  /** Shorter than this inside the radius: walked past, not visited. */
  passedS: 30,
} as const;

export const STOP_RULES = {
  /**
   * Staying within this distance of where the stop began is standing still —
   * GPS wanders a few metres around a standing walker, so hop-by-hop speeds
   * aren't zero; 15 m over a minute is under 0.5 m/s on average.
   */
  radiusM: 15,
  /** A stop lasts at least this long. */
  minS: 60,
} as const;

/** Moving speed is the median of the speeds over windows of this length. */
export const SPEED_WINDOW_M = 1000;
/** With no full window, the moving average counts once this far is walked. */
const SPEED_MIN_M = 300;

export interface CachePoint {
  id: number;
  lng: number;
  lat: number;
}

export interface DetectedVisit {
  cacheId: number;
  /** Seconds since the walk's start: first and last point within the radius. */
  arriveS: number;
  leaveS: number;
  /** Inside the radius for less than {@link VISIT_RULES.passedS}. */
  passed: boolean;
}

export interface Interval {
  startS: number;
  endS: number;
}

/**
 * When the walk was at each cache (ADR-0044). Every run of points within
 * {@link VISIT_RULES.radiusM} of a cache is an interval; intervals less than
 * {@link VISIT_RULES.mergeGapS} apart merge (a step back out of the circle while
 * searching). When a cache was reached more than once — a loop passing its
 * start — the longest stay is the visit. Sorted by arrival. Pure.
 */
export function detectVisits(
  points: readonly TrackPoint[],
  caches: readonly CachePoint[],
): DetectedVisit[] {
  const out: DetectedVisit[] = [];
  for (const c of caches) {
    const runs: Interval[] = [];
    let open: Interval | null = null;
    for (const p of points) {
      const inside =
        haversineMeters([p[1], p[2]], [c.lng, c.lat]) <= VISIT_RULES.radiusM;
      if (inside) {
        if (open) open.endS = p[0];
        else open = { startS: p[0], endS: p[0] };
      } else if (open) {
        runs.push(open);
        open = null;
      }
    }
    if (open) runs.push(open);
    if (runs.length === 0) continue;
    const merged: Interval[] = [runs[0]!];
    for (const r of runs.slice(1)) {
      const last = merged[merged.length - 1]!;
      if (r.startS - last.endS < VISIT_RULES.mergeGapS) last.endS = r.endS;
      else merged.push({ ...r });
    }
    const best = merged.reduce((a, b) =>
      b.endS - b.startS > a.endS - a.startS ? b : a,
    );
    out.push({
      cacheId: c.id,
      arriveS: best.startS,
      leaveS: best.endS,
      passed: best.endS - best.startS < VISIT_RULES.passedS,
    });
  }
  return out.sort((a, b) => a.arriveS - b.arriveS || a.cacheId - b.cacheId);
}

/**
 * Where the walker stood still (ADR-0044): runs of points that stay within
 * {@link STOP_RULES.radiusM} of the run's first point for at least
 * {@link STOP_RULES.minS}. Pure.
 */
export function detectStops(points: readonly TrackPoint[]): Interval[] {
  const stops: Interval[] = [];
  let i = 0;
  while (i < points.length) {
    const anchor = points[i]!;
    let j = i + 1;
    while (
      j < points.length &&
      haversineMeters([anchor[1], anchor[2]], [points[j]![1], points[j]![2]]) <=
        STOP_RULES.radiusM
    )
      j += 1;
    const last = points[j - 1]!;
    if (last[0] - anchor[0] >= STOP_RULES.minS) {
      stops.push({ startS: anchor[0], endS: last[0] });
      i = j;
    } else i += 1;
  }
  return stops;
}

/** Seconds covered by a set of intervals (overlaps counted once). Pure. */
export function coveredSeconds(intervals: readonly Interval[]): number {
  const sorted = [...intervals].sort((a, b) => a.startS - b.startS);
  let total = 0;
  let curS = -Infinity;
  let curE = -Infinity;
  for (const i of sorted) {
    if (i.startS > curE) {
      if (curE > curS) total += curE - curS;
      curS = i.startS;
      curE = i.endS;
    } else curE = Math.max(curE, i.endS);
  }
  if (curE > curS) total += curE - curS;
  return total;
}

/**
 * Walking speed while walking (ADR-0044), in m/s: hops inside a visit or a
 * stop are left out, the rest is cut into ~{@link SPEED_WINDOW_M} windows, and
 * the median window speed is the answer — robust to one slow climb or a jog to
 * beat the rain. A walk without a full window uses its moving average once
 * {@link SPEED_MIN_M} are walked; null below that. Pure.
 */
export function movingSpeed(
  points: readonly TrackPoint[],
  excluded: readonly Interval[],
): { mps: number | null; movingSeconds: number } {
  const inExcluded = (t: number) =>
    excluded.some((x) => t > x.startS && t <= x.endS);
  const speeds: number[] = [];
  let winM = 0;
  let winS = 0;
  let allM = 0;
  let allS = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    // A hop belongs to the interval its midpoint lies in.
    if (inExcluded((a[0] + b[0]) / 2)) continue;
    const m = haversineMeters([a[1], a[2]], [b[1], b[2]]);
    const s = b[0] - a[0];
    winM += m;
    winS += s;
    allM += m;
    allS += s;
    if (winM >= SPEED_WINDOW_M) {
      if (winS > 0) speeds.push(winM / winS);
      winM = 0;
      winS = 0;
    }
  }
  if (speeds.length > 0) return { mps: median(speeds), movingSeconds: allS };
  if (allM >= SPEED_MIN_M && allS > 0)
    return { mps: allM / allS, movingSeconds: allS };
  return { mps: null, movingSeconds: allS };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export interface TrackStats {
  meters: number;
  seconds: number;
  movingSeconds: number;
  /** Null when too little was walked to say. */
  movingKmh: number | null;
  stopSeconds: number;
  visits: DetectedVisit[];
}

/** Everything the engine computes from a track and the caches near it. Pure. */
export function computeTrackStats(
  points: readonly TrackPoint[],
  caches: readonly CachePoint[],
): TrackStats {
  const visits = detectVisits(points, caches);
  const stops = detectStops(points);
  const atCaches = visits
    .filter((v) => !v.passed)
    .map((v) => ({ startS: v.arriveS, endS: v.leaveS }));
  const { mps, movingSeconds } = movingSpeed(points, [...atCaches, ...stops]);
  // Time stood still away from caches: a stop that overlaps a visit is search time.
  const stopSeconds = Math.max(
    0,
    coveredSeconds([...stops, ...atCaches]) - coveredSeconds(atCaches),
  );
  return {
    meters: round1(trackMeters(points)),
    seconds: points.length ? points[points.length - 1]![0] - points[0]![0] : 0,
    movingSeconds: Math.round(movingSeconds),
    movingKmh: mps === null ? null : round1(mps * 3.6),
    stopSeconds: Math.round(stopSeconds),
    visits,
  };
}

const round1 = (x: number) => Math.round(x * 10) / 10;

export interface LegComparison {
  fromCacheId: number;
  toCacheId: number;
  plannedMeters: number;
  walkedMeters: number;
  walkedSeconds: number;
}

/**
 * Planned vs walked per leg (FR-A3): for each planned cache→cache leg whose two
 * caches were both visited in that order, the track walked from leaving the
 * first to arriving at the second. Parking legs and legs between caches not
 * visited are left out. Pure.
 */
export function compareLegs(
  points: readonly TrackPoint[],
  visits: readonly Pick<DetectedVisit, "cacheId" | "arriveS" | "leaveS">[],
  legs: readonly { fromCacheId: number; toCacheId: number; meters: number }[],
): LegComparison[] {
  const at = new Map(visits.map((v) => [v.cacheId, v]));
  const out: LegComparison[] = [];
  for (const leg of legs) {
    const from = at.get(leg.fromCacheId);
    const to = at.get(leg.toCacheId);
    if (!from || !to || to.arriveS <= from.leaveS) continue;
    const slice = points.filter(
      (p) => p[0] >= from.leaveS && p[0] <= to.arriveS,
    );
    out.push({
      fromCacheId: leg.fromCacheId,
      toCacheId: leg.toCacheId,
      plannedMeters: leg.meters,
      walkedMeters: round1(trackMeters(slice)),
      walkedSeconds: to.arriveS - from.leaveS,
    });
  }
  return out;
}
