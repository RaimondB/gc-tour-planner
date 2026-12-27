// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { PlanInput, PlanLoopInput } from "@gctp/shared/tours";
import { timeBudgetMinutes } from "@gctp/shared/route-profiles";
import { narrowRange, type SearchParams } from "../../lib/search-params.js";
import type { PlanSettings } from "./PlannerSidebar.js";

type PickedStart = readonly [number, number] | null;

/** What to ask the server, and the key of the settings it was asked with. */
export interface DiscoverRequest {
  input: PlanInput;
  key: string;
}
export interface PlanRequest {
  /** A found cluster's id, "area" for the drawn area, or "manual". */
  clusterId: string;
  input: PlanLoopInput;
  key: string;
}

/**
 * Stable key over just the settings (+ user-supplied start) that feed
 * `planLoop`. Used to detect when the Tour step's controls have drifted from
 * the settings the current plan was built with, so we can surface a
 * "settings changed → Replan" affordance. `avgWalkingKmh` only counts while a
 * time budget is set (it then feeds the plan's time model); otherwise it's a
 * client-side display factor (tour stats recompute live, no replan needed).
 */
export function planLoopSettingsKey(
  s: PlanSettings,
  pickedStart: PickedStart,
): string {
  return JSON.stringify({
    distanceBudgetMeters: s.distanceBudgetMeters,
    timePerCacheMinutes: s.timePerCacheMinutes,
    alStageVisitMinutes: s.alStageVisitMinutes,
    completeAdventuresOnly: s.completeAdventuresOnly,
    adventureInterleave: s.adventureInterleave,
    toolBonusMinutes: s.toolBonusMinutes,
    startPreference: s.startPreference,
    maxLinkMeters: s.maxLinkMeters,
    fringeTrimMeters: s.fringeTrimMeters,
    osmParkingAccessFilter: [...s.osmParkingAccessFilter].sort(),
    osmParkingFeeFilter: s.osmParkingFeeFilter,
    visitMinutesByType: Object.entries(s.visitMinutesByType).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
    timeBudgetMinutes: planTimeBudget(s) ?? null,
    walkingKmh: planTimeBudget(s) === undefined ? null : s.avgWalkingKmh,
    // The start rides on the map-picked point now (not the search center), so
    // re-picking a start flags the plan stale.
    userStart: s.startPreference === "user-supplied-point" ? pickedStart : null,
  });
}

/** The plan's time budget: time available minus the buffer, or none. */
function planTimeBudget(s: PlanSettings): number | undefined {
  return timeBudgetMinutes({
    distanceBudgetMeters: s.distanceBudgetMeters,
    durationMinutes: s.durationMinutes,
    bufferMinutes: s.bufferMinutes,
  });
}

/**
 * Stable key over EVERY input to `discoverClusters` — the search params that
 * define the cluster pool plus the discovery-influencing plan settings. When
 * this drifts after clusters were discovered, the discovered clusters no longer
 * match the inputs → we mark them stale and prompt a re-discover (so a moved
 * circle, a tighter filter, or a changed clustering knob all surface the
 * "Re-discover" affordance).
 */
export function discoverInputKey(p: SearchParams, s: PlanSettings): string {
  return JSON.stringify({
    // Search pool
    center: p.center,
    radiusM: p.radiusM,
    types: [...p.types].sort(),
    excludeFound: p.excludeFound,
    contexts: [...p.contexts].sort(),
    includeDisabled: p.includeDisabled,
    solvedMysteriesOnly: p.solvedMysteriesOnly,
    multiSubtype: p.multiSubtype,
    hideToolCaches: p.hideToolCaches,
    difficulty: narrowRange(p.difficulty),
    terrain: narrowRange(p.terrain),
    // Discovery settings (all feed discoverClusters)
    minClusterSize: s.minClusterSize,
    maxLinkMeters: s.maxLinkMeters,
    distanceBudgetMeters: s.distanceBudgetMeters,
    clusteringStrategy: s.clusteringStrategy,
    includeAdventuresInClustering: s.includeAdventuresInClustering,
    topNClusters: s.topNClusters,
    landuseWeight: s.landuseWeight,
    centerProximityWeight: s.centerProximityWeight,
    varietyWeight: s.varietyWeight,
    preferredTypes: [...s.preferredTypes].sort(),
    preferredTypeWeight: s.preferredTypeWeight,
    excludeSavedTourCaches: s.excludeSavedTourCaches,
    landuseProfileId: s.landuseProfileId ?? null,
    startPreference: s.startPreference,
    osmParkingAccessFilter: [...s.osmParkingAccessFilter].sort(),
    osmParkingFeeFilter: s.osmParkingFeeFilter,
  });
}

/** Plan a loop through `cacheIds` with the settings and start of this moment. */
export function planRequest(
  clusterId: string,
  cacheIds: readonly number[],
  s: PlanSettings,
  pickedStart: PickedStart,
): PlanRequest {
  return {
    clusterId,
    key: planLoopSettingsKey(s, pickedStart),
    input: {
      cacheIds: [...cacheIds],
      distanceBudgetMeters: s.distanceBudgetMeters,
      timePerCacheMinutes: s.timePerCacheMinutes,
      alStageVisitMinutes: s.alStageVisitMinutes,
      completeAdventuresOnly: s.completeAdventuresOnly,
      adventureInterleave: s.adventureInterleave,
      toolBonusMinutes: s.toolBonusMinutes,
      startPreference: s.startPreference,
      maxLinkMeters: s.maxLinkMeters,
      fringeTrimMeters: s.fringeTrimMeters,
      ...(s.startPreference === "user-supplied-point" && pickedStart
        ? { userSuppliedStart: [pickedStart[0], pickedStart[1]] }
        : {}),
      osmParkingAccessFilter: [...s.osmParkingAccessFilter],
      osmParkingFeeFilter: s.osmParkingFeeFilter,
      visitMinutesByType: { ...s.visitMinutesByType },
      walkingKmh: s.avgWalkingKmh,
      timeBudgetMinutes: planTimeBudget(s),
    },
  };
}

/** Search for clusters with the filters and settings of this moment. */
export function discoverRequest(
  p: SearchParams,
  s: PlanSettings,
): DiscoverRequest {
  return {
    key: discoverInputKey(p, s),
    input: {
      center: p.center,
      radiusM: p.radiusM,
      minClusterSize: s.minClusterSize,
      maxLinkMeters: s.maxLinkMeters,
      distanceBudgetMeters: s.distanceBudgetMeters,
      hardFilters: {
        types: p.types.length > 0 ? p.types : undefined,
        solvedMysteriesOnly: p.solvedMysteriesOnly || undefined,
        multiSubtype: p.multiSubtype !== "all" ? p.multiSubtype : undefined,
        hideToolCaches: p.hideToolCaches || undefined,
        contexts: p.contexts.length > 0 ? p.contexts : undefined,
        difficulty: narrowRange(p.difficulty),
        terrain: narrowRange(p.terrain),
      },
      softPreferences: {
        clusterDensityWeight: 1,
        loopCompactnessWeight: 1,
        landuseWeight: s.landuseWeight,
        centerProximityWeight: s.centerProximityWeight,
        varietyWeight: s.varietyWeight,
        preferredTypes: [...s.preferredTypes],
        preferredTypeWeight: s.preferredTypeWeight,
        ...(s.landuseProfileId ? { landuseProfileId: s.landuseProfileId } : {}),
      },
      startPreference: s.startPreference,
      clusteringStrategy: s.clusteringStrategy,
      includeAdventuresInClustering: s.includeAdventuresInClustering,
      excludeSavedTourCaches: s.excludeSavedTourCaches,
      topNClusters: s.topNClusters,
      // Cluster discovery (Pass 1) doesn't use the start point — it's a
      // Pass-2 parking concern — so we don't send it here. The map-picked
      // start rides only on planLoop.
      osmParkingAccessFilter: [...s.osmParkingAccessFilter],
      osmParkingFeeFilter: s.osmParkingFeeFilter,
    },
  };
}
