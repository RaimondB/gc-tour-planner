// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from "react";
import type { GeoJsonLineString } from "@gctp/shared/geo";
import type { OffPathRanges, PlanResult } from "@gctp/shared/tours";

const PREFIX = "gctp:";

/**
 * `useState` that also persists the value to `localStorage`. On mount we
 * read the stored value (if any) and use it as the initial state; on
 * every change we write back. Resilient to:
 *
 *   * `localStorage` being unavailable (private-mode quirks, quota
 *     exceeded) — falls back to in-memory state without crashing.
 *   * Invalid JSON or shape drift — returns the supplied `initial`.
 *   * **Object-shape evolution**: when `initial` is a plain object,
 *     the stored snapshot is shallow-merged on top of `initial`, so
 *     fields added in a later release fall back to their defaults
 *     instead of being undefined.
 *
 * Not appropriate for sensitive data or large payloads (the 5 MB
 * per-origin localStorage cap and the synchronous write on every change
 * matter for big arrays).
 */
export function useLocalStorageState<T>(
  key: string,
  initial: T,
): [T, (next: T | ((prev: T) => T)) => void] {
  const fullKey = PREFIX + key;
  const [v, setV] = useState<T>(() => loadOrDefault(fullKey, initial));
  // Track the last write to avoid round-tripping the initial value back
  // through localStorage on the first render (the read already set it).
  const lastWrittenRef = useRef<string | null>(null);
  useEffect(() => {
    try {
      const json = JSON.stringify(v);
      if (json !== lastWrittenRef.current) {
        localStorage.setItem(fullKey, json);
        lastWrittenRef.current = json;
      }
    } catch {
      // Quota exceeded or storage disabled — best effort; state stays
      // in-memory for this session.
    }
  }, [fullKey, v]);
  return [v, setV];
}

function loadOrDefault<T>(fullKey: string, initial: T): T {
  try {
    const raw = localStorage.getItem(fullKey);
    if (raw === null) return initial;
    const parsed = JSON.parse(raw);
    // Shallow-merge for object-shape resilience. Arrays / primitives
    // pass through as-is.
    if (
      typeof initial === "object" &&
      initial !== null &&
      !Array.isArray(initial) &&
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return { ...initial, ...parsed } as T;
    }
    return parsed as T;
  } catch {
    return initial;
  }
}

/**
 * Stable 8-char hex signature for a planned tour. Used to key
 * `localStorage` entries that hold the user's manual leg-route edits
 * — when a new plan with a different signature arrives we want
 * yesterday's edits left alone in storage, not silently re-applied to
 * a different cluster.
 *
 * Inputs: the visit-order cache ids + the parking coordinates rounded
 * to 5 decimal places (~1 m). Identical math to the planner's
 * `stableClusterId` so signatures match what the planner could in
 * future ship server-side. FNV-1a 32-bit.
 */
export function planSignature(result: PlanResult): string {
  let h = 0x811c9dc5;
  const eat = (v: number): void => {
    let x = v | 0;
    for (let b = 0; b < 4; b += 1) {
      h ^= x & 0xff;
      h = Math.imul(h, 0x01000193);
      x >>>= 8;
    }
  };
  for (const id of result.orderedCacheIds) eat(id);
  // Round parking to 5 decimals (~1 m) so floating-point noise doesn't
  // bust the signature for an otherwise-identical plan.
  const [lng, lat] = result.parking.point.coordinates;
  eat(Math.round((lng ?? 0) * 1e5));
  eat(Math.round((lat ?? 0) * 1e5));
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * Evict persisted leg-edit entries (`plan-edits:*`) for every plan except
 * `keepSignature`. Each distinct planned tour writes its own key, and nothing
 * else ever removes them, so without pruning they grow unbounded toward the
 * per-origin localStorage quota over a long session (each `via` pick stores a
 * full OSRM geometry). Called whenever a plan is active to keep only the
 * current plan's edits. No-op when localStorage is unavailable. Pass `null` to
 * drop them all.
 */
export function prunePlanEditKeys(keepSignature: string | null): void {
  try {
    const prefix = `${PREFIX}plan-edits:`;
    const keep = keepSignature !== null ? `${prefix}${keepSignature}` : null;
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k !== null && k.startsWith(prefix) && k !== keep) stale.push(k);
    }
    for (const k of stale) localStorage.removeItem(k);
  } catch {
    /* localStorage unavailable (private mode, quota) — nothing to prune */
  }
}

// ── Per-leg pick (FR-T11) ────────────────────────────────────────────
//
// Two kinds of edit are persisted per leg:
//
//   * `alt`  — user picked one of the OSRM alternatives the loop-aware
//              picker already considered (no extra OSRM cost).
//   * `via`  — user dragged a via-waypoint on the map; we store the
//              final via coord + the OSRM `from → via → to` geometry.
//              The geometry is persisted so reloading restores the line
//              without re-hitting OSRM; the via coord is kept so the
//              user can re-grab and refine the marker.
//
// The union is open: legPicks for an arbitrary localStorage entry may
// also contain an `undefined` slot. Resolve via `resolvePick` so call
// sites stay tidy and never have to repeat the fallback dance.

export interface LegPickAlt {
  kind: "alt";
  altIndex: number;
}

export interface LegPickVia {
  kind: "via";
  via: [number, number];
  meters: number;
  seconds: number;
  geometry: GeoJsonLineString;
  /** Off-path vertex ranges of `geometry` (ADR-0051). */
  offPath?: OffPathRanges;
}

export type LegPick = LegPickAlt | LegPickVia;

export type LegPicks = Record<number, LegPick>;

/**
 * Resolve a per-leg pick into the actual geometry + meters/seconds the
 * UI should render and aggregate. Defensive against:
 *  - missing pick (no edit applied → planner's selected alternative)
 *  - legacy stored values (a bare number from the pre-via shape →
 *    treated as an `alt` pick)
 *  - out-of-range `altIndex` (falls back to the first alternative)
 *  - solver-path legs with `alternatives: []` (returns the planner's
 *    chosen meters/seconds from the leg envelope).
 */
export function resolvePick(
  leg: {
    meters: number;
    seconds: number;
    geometry: GeoJsonLineString;
    offPath?: OffPathRanges;
    alternatives: readonly {
      meters: number;
      seconds: number;
      geometry: GeoJsonLineString;
      offPath?: OffPathRanges;
    }[];
    selectedAlternativeIndex: number;
  },
  pick: LegPick | number | undefined,
): {
  meters: number;
  seconds: number;
  geometry: GeoJsonLineString;
  offPath?: OffPathRanges;
} {
  if (pick && typeof pick === "object" && pick.kind === "via") {
    return {
      meters: pick.meters,
      seconds: pick.seconds,
      geometry: pick.geometry,
      offPath: pick.offPath,
    };
  }
  const idx =
    pick && typeof pick === "object" && pick.kind === "alt"
      ? pick.altIndex
      : typeof pick === "number"
        ? pick
        : leg.selectedAlternativeIndex;
  const alt = leg.alternatives[idx] ?? leg.alternatives[0];
  if (alt)
    return {
      meters: alt.meters,
      seconds: alt.seconds,
      geometry: alt.geometry,
      offPath: alt.offPath,
    };
  // Solver path — no alternatives surfaced. Use the leg envelope's own
  // meters/seconds/geometry, which `PlanResult.legs` carries verbatim
  // for the chosen pick.
  return {
    meters: leg.meters,
    seconds: leg.seconds,
    geometry: leg.geometry,
    offPath: leg.offPath,
  };
}

/**
 * The tour polyline with the user's per-leg edits applied (alt swaps /
 * via-points). Returns the planner's original polyline when there are no edits.
 * Shared so the Tour-step quick download and the result-panel download produce
 * an identical track.
 */
export function buildEditedPolyline(
  result: PlanResult,
  legPicks: LegPicks,
): PlanResult["polyline"] {
  const hasEdits = Object.keys(legPicks).length > 0;
  if (!hasEdits || result.legs.length === 0) return result.polyline;
  return {
    type: "LineString",
    coordinates: result.legs.flatMap((leg, i) => {
      const r = resolvePick(leg, legPicks[leg.index]);
      const coords = r.geometry.coordinates;
      // Drop the duplicated junction vertex on inner legs.
      return i === 0 ? coords : coords.slice(1);
    }),
  };
}

/**
 * Bake the user's per-leg edits (alt swaps / via-points) into a PlanResult so an
 * **edited tour can be re-saved** (FR-P2.4) and re-render the edits when reopened.
 * For each leg the resolved geometry/meters/seconds become the leg envelope; an
 * `alt` pick re-points `selectedAlternativeIndex`, and a `via` pick is appended
 * as a new alternative and selected (so `alternatives` stays non-empty and the
 * custom detour survives the round-trip). The polyline + distance/time totals are
 * recomputed from the resolved legs; `visitMinutes` and `scoreBreakdown` are left
 * as the planner produced them (a leg edit changes the walk, not the stops).
 * Returns the plan unchanged when there are no edits.
 */
/** The leg with its off-path ranges replaced (dropped when the pick has none). */
function withOffPath<L extends { offPath?: OffPathRanges }>(
  leg: L,
  offPath: OffPathRanges | undefined,
): L {
  const { offPath: _old, ...rest } = leg;
  return (offPath ? { ...rest, offPath } : rest) as L;
}

export function applyLegEdits(
  plan: PlanResult,
  legPicks: LegPicks,
): PlanResult {
  const hasEdits = Object.keys(legPicks).length > 0;
  if (!hasEdits || plan.legs.length === 0) return plan;

  let meters = 0;
  let seconds = 0;
  const legs = plan.legs.map((leg) => {
    const pick = legPicks[leg.index];
    const r = resolvePick(leg, pick);
    meters += r.meters;
    seconds += r.seconds;
    if (pick && typeof pick === "object" && pick.kind === "via") {
      const alternatives = [
        ...leg.alternatives,
        {
          meters: r.meters,
          seconds: r.seconds,
          geometry: r.geometry,
          ...(r.offPath ? { offPath: r.offPath } : {}),
        },
      ];
      return {
        ...withOffPath(leg, r.offPath),
        meters: r.meters,
        seconds: r.seconds,
        geometry: r.geometry,
        alternatives,
        selectedAlternativeIndex: alternatives.length - 1,
      };
    }
    // `alt` pick (or none): select the chosen alternative, clamped to a real
    // index so the stored plan never points past the array.
    const altIndex =
      pick && typeof pick === "object" && pick.kind === "alt"
        ? pick.altIndex
        : typeof pick === "number"
          ? pick
          : leg.selectedAlternativeIndex;
    const selectedAlternativeIndex =
      altIndex >= 0 && altIndex < leg.alternatives.length
        ? altIndex
        : leg.selectedAlternativeIndex;
    return {
      ...withOffPath(leg, r.offPath),
      meters: r.meters,
      seconds: r.seconds,
      geometry: r.geometry,
      selectedAlternativeIndex,
    };
  });

  return {
    ...plan,
    legs,
    polyline: buildEditedPolyline(plan, legPicks),
    totals: { ...plan.totals, meters, seconds },
  };
}
