// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type {
  ClusterCandidate,
  ClusterDiagnostics,
  PlanResult,
} from "@gctp/shared/tours";

/** The saved tour that "Save changes" overwrites (FR-P2.4). */
export interface SaveTarget {
  id: string;
  name: string;
}

/** What a search found, and what the user chose from it. */
export interface FoundClusters {
  clusters: ClusterCandidate[] | null;
  diagnostics: ClusterDiagnostics | null;
  chosenClusterId: string | null;
  focusedClusterId: string | null;
  /** Caches selected by hand (shift-click), to plan or for the Cluster Lab. */
  selectedCacheIds: ReadonlySet<number>;
  /** Search and settings the clusters belong to: "Re-discover" compares it. */
  discoveredInputKey: string | null;
}

/** A planned tour that isn't saved, or a saved one with an unsaved replan. */
export interface UnsavedTour {
  plan: PlanResult | null;
  /** Settings the plan belongs to: "settings changed" compares it. */
  plannedKey: string | null;
  /** Start point picked on the map ([lng, lat]), also before there is a plan. */
  pickedStart: [number, number] | null;
  /**
   * The saved tour this is a change of. It stays through any number of
   * replans; a new search starts a new tour, and so does opening one.
   */
  editingTour: SaveTarget | null;
}

export interface PlanningState {
  found: FoundClusters;
  unsaved: UnsavedTour;
  /** The plan being made, with what was fixed when the user asked for it. */
  planning: {
    request: number;
    key: string;
    clusterId: string;
    target: SaveTarget | null;
  } | null;
  /** The search under way. */
  searching: {
    request: number;
    key: string;
    /** The user opened or planned a tour since: the answer leaves it alone. */
    tourIsNewer: boolean;
  } | null;
  /** Why the last plan failed, and the tour on screen at that moment. */
  failedPlan: { error: Error; shown: PlanResult | null } | null;
  searchError: Error | null;
}

const NOTHING_FOUND: FoundClusters = {
  clusters: null,
  diagnostics: null,
  chosenClusterId: null,
  focusedClusterId: null,
  selectedCacheIds: new Set(),
  discoveredInputKey: null,
};
const NO_TOUR: UnsavedTour = {
  plan: null,
  plannedKey: null,
  pickedStart: null,
  editingTour: null,
};
export const NOTHING_PLANNED: PlanningState = {
  found: NOTHING_FOUND,
  unsaved: NO_TOUR,
  planning: null,
  searching: null,
  failedPlan: null,
  searchError: null,
};

export type PlanningStep =
  | { type: "searchStarted"; request: number; key: string }
  | {
      type: "clustersFound";
      request: number;
      clusters: ClusterCandidate[];
      diagnostics: ClusterDiagnostics;
    }
  | { type: "searchFailed"; request: number; error: Error }
  | { type: "clusterPicked"; id: string }
  | { type: "clusterFocused"; id: string | null }
  | { type: "clusterGrown"; id: string; cacheIds: number[] }
  | { type: "cachesSelected"; ids: ReadonlySet<number> }
  /** The search circle was moved, by the user or to cover what is shown. */
  | { type: "searchAreaChanged" }
  /** `from` and `to` are the keys of the search before and after. */
  | { type: "searchAreaCovered"; from: string; to: string }
  | { type: "startPicked"; point: [number, number] | null }
  | {
      type: "planStarted";
      request: number;
      key: string;
      clusterId: string;
      target: SaveTarget | null;
    }
  | { type: "planReady"; request: number; plan: PlanResult }
  | {
      type: "planFailed";
      request: number;
      error: Error;
      shown: PlanResult | null;
    }
  /** The user asked for a saved tour; it may still have to load. */
  | { type: "tourOpening" }
  | { type: "tourOpened" }
  | { type: "tourRenamed"; id: string; name: string }
  | { type: "tourDeleted"; id: string }
  | { type: "cleared" }
  | { type: "reset" };

/**
 * One step of the planning session. An answer counts only while its request is
 * still the one waited for: a step that makes it out of date drops the request.
 */
export function planningStep(
  s: PlanningState,
  step: PlanningStep,
): PlanningState {
  switch (step.type) {
    case "searchStarted":
      return {
        ...s,
        searching: { request: step.request, key: step.key, tourIsNewer: false },
        searchError: null,
        planning: null,
        failedPlan: null,
      };
    case "clustersFound": {
      if (s.searching?.request !== step.request) return s;
      const { key, tourIsNewer } = s.searching;
      const first = step.clusters[0]?.clusterId ?? null;
      return {
        ...s,
        searching: null,
        found: {
          ...s.found,
          clusters: step.clusters,
          diagnostics: step.diagnostics,
          discoveredInputKey: key,
          // The top candidate is picked, so "Plan cluster #1" is ready to use.
          chosenClusterId: tourIsNewer ? s.found.chosenClusterId : first,
          focusedClusterId: first,
        },
        unsaved: tourIsNewer ? s.unsaved : withoutTour(s.unsaved),
      };
    }
    case "searchFailed":
      if (s.searching?.request !== step.request) return s;
      return { ...s, searching: null, searchError: step.error };

    case "clusterPicked": {
      const other = step.id !== s.found.chosenClusterId;
      return {
        ...s,
        found: {
          ...s.found,
          chosenClusterId: step.id,
          focusedClusterId: step.id,
        },
        // The plan was of the cluster before. The tour being changed stays:
        // planning another cluster changes that tour.
        unsaved: other
          ? { ...s.unsaved, plan: null, plannedKey: null }
          : s.unsaved,
        failedPlan: other ? null : s.failedPlan,
      };
    }
    case "clusterFocused":
      return { ...s, found: { ...s.found, focusedClusterId: step.id } };
    case "clusterGrown":
      return {
        ...s,
        found: {
          ...s.found,
          clusters:
            s.found.clusters?.map((c) =>
              c.clusterId === step.id ? { ...c, cacheIds: step.cacheIds } : c,
            ) ?? null,
        },
      };
    case "cachesSelected":
      return {
        ...s,
        found: { ...s.found, selectedCacheIds: step.ids },
        // Why the set before wasn't planned says nothing about this one.
        failedPlan: s.found.chosenClusterId === "manual" ? null : s.failedPlan,
      };

    case "searchAreaChanged":
      // Looking elsewhere, with no plan on screen: what is planned next is new.
      return s.unsaved.plan
        ? s
        : { ...s, unsaved: { ...s.unsaved, editingTour: null } };
    case "searchAreaCovered": {
      // Not a new search: clusters that were up to date stay so, and outdated
      // ones stay outdated. The same goes for a search under way.
      const moved = <K extends string | null>(key: K) =>
        key === step.from ? step.to : key;
      return {
        ...s,
        found: {
          ...s.found,
          discoveredInputKey: moved(s.found.discoveredInputKey),
        },
        searching: s.searching && {
          ...s.searching,
          key: moved(s.searching.key),
        },
      };
    }

    case "startPicked":
      return { ...s, unsaved: { ...s.unsaved, pickedStart: step.point } };

    case "planStarted":
      return {
        ...s,
        planning: {
          request: step.request,
          key: step.key,
          clusterId: step.clusterId,
          target: step.target,
        },
        failedPlan: null,
        searchError: null,
        searching: s.searching && { ...s.searching, tourIsNewer: true },
        found: { ...s.found, chosenClusterId: step.clusterId },
      };
    case "planReady": {
      if (s.planning?.request !== step.request) return s;
      const { key, clusterId, target } = s.planning;
      return {
        ...s,
        planning: null,
        // The cluster of this plan, also when another card was tapped since.
        found: { ...s.found, chosenClusterId: clusterId },
        unsaved: {
          plan: step.plan,
          plannedKey: key,
          pickedStart: s.unsaved.pickedStart,
          editingTour: target,
        },
      };
    }
    case "planFailed":
      if (s.planning?.request !== step.request) return s;
      return {
        ...s,
        planning: null,
        failedPlan: { error: step.error, shown: step.shown },
      };

    case "tourOpening":
      return {
        ...s,
        planning: null,
        failedPlan: null,
        searchError: null,
        searching: s.searching && { ...s.searching, tourIsNewer: true },
      };
    case "tourOpened":
      return {
        ...s,
        unsaved: NO_TOUR,
        // Replan is about the opened tour now, not about a cluster.
        found: { ...s.found, chosenClusterId: null },
      };

    case "tourRenamed": {
      const renamed = (t: SaveTarget | null) =>
        t?.id === step.id ? { id: step.id, name: step.name } : t;
      return withTarget(s, renamed);
    }
    case "tourDeleted":
      return withTarget(s, (t) => (t?.id === step.id ? null : t));

    case "cleared":
      return {
        ...NOTHING_PLANNED,
        found: { ...NOTHING_FOUND, selectedCacheIds: s.found.selectedCacheIds },
        unsaved: withoutTour(s.unsaved),
      };
    case "reset":
      return NOTHING_PLANNED;
  }
}

/** No plan any more; a start picked for the next one stays. */
function withoutTour(unsaved: UnsavedTour): UnsavedTour {
  return { ...NO_TOUR, pickedStart: unsaved.pickedStart };
}

/** Change the save target, also of the plan that is still being made. */
function withTarget(
  s: PlanningState,
  change: (t: SaveTarget | null) => SaveTarget | null,
): PlanningState {
  return {
    ...s,
    unsaved: { ...s.unsaved, editingTour: change(s.unsaved.editingTour) },
    planning: s.planning && {
      ...s.planning,
      target: change(s.planning.target),
    },
  };
}
