// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { RouteProfileSettings } from "@gctp/shared/route-profiles";
import type { WalkCalibration, WalkReplanResult } from "@gctp/shared/walks";

/**
 * The walk as `walk-store.ts` keeps it in this browser. A walk stored by an
 * older version is read as this too, so a new field must be able to be missing.
 */

export type LngLat = [number, number];
export type Outcome = "found" | "dnf" | "skipped";

export interface WalkSession {
  id: string;
  /** The account that started it. Missing in walks stored by older versions. */
  userId?: string;
  startedAt: string;
  profileId: string | null;
  profileName: string;
  /** Snapshot: the walk keeps its settings even if the profile is edited. */
  profile: RouteProfileSettings;
  /** Back at the return point by this time (ISO). */
  deadline: string;
  /**
   * Set when the walk was given a duration (not a back-by time): until the
   * start point is reached, the deadline slides — getting there doesn't eat
   * the walk's time.
   */
  durationMinutes: number | null;
  returnPoint: LngLat;
  /** Where the walk starts (a map point, or where the user was). */
  startPoint: LngLat;
  /**
   * True until the walker reaches the start point. Plans then start at
   * `startPoint`, not at the live position, and nothing is tracked yet.
   */
  pendingStart: boolean;
  /** Visits in the order they happened. */
  log: {
    cacheId: number;
    outcome: Outcome;
    arrivedAt: string | null;
    at: string;
  }[];
  /** The cache the walker is standing at (auto-arrive), until they log it. */
  atCache: { cacheId: number; since: string } | null;
  /** "Go here next" — always first until visited or cleared. */
  lockedNextId: number | null;
  /** The latest server plan, and when / from where it was made. */
  plan: WalkReplanResult | null;
  plannedAt: string | null;
  /**
   * Planned minutes-at-the-cache (ms) by cache id, remembered from every plan
   * — a stop leaves the plan once logged, but calibration still needs it.
   */
  plannedVisitMs: Record<number, number>;
  /** Stop details seen in any plan — names and places for the log and saving. */
  knownStops: Record<number, KnownStop>;
  calibration: WalkCalibration;
  /** Found marks made offline, sent when back online. */
  pendingFinds: number[];
  /** Thinned GPS track [lng, lat, epoch ms] — pace calibration + saved route. */
  track: [number, number, number][];
}

export type KnownStop = Pick<
  WalkReplanResult["order"][number],
  "code" | "name" | "type" | "location"
>;
