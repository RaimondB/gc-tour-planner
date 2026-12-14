// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Walked activities ("walks" in the UI): an imported walk, its statistics and
// the tour it belongs to (FR-A1–FR-A5, ADR-0044).

import { z } from "zod";
import { GeoJsonPoint } from "../geo/index.js";

export * from "./track.js";
export * from "./stats.js";

export const ActivitySource = z.enum(["gpx", "fit", "device", "garmin"]);
export type ActivitySource = z.infer<typeof ActivitySource>;

/** What can be set by hand for a cache on a walk. */
export const VisitOutcome = z.enum(["found", "dnf", "skipped"]);
export type VisitOutcome = z.infer<typeof VisitOutcome>;

/**
 * A visit's outcome as shown: set by hand, or worked out from the user's finds
 * and syncs ({@link resolveVisitOutcome}) — `pending` until a sync after the
 * walk says.
 */
export const ResolvedOutcome = z.enum(["found", "dnf", "skipped", "pending"]);
export type ResolvedOutcome = z.infer<typeof ResolvedOutcome>;

/** [tOffsetS, lng, lat] — seconds since the walk's start. */
export const ActivityPoints = z
  .array(z.tuple([z.number().nonnegative(), z.number(), z.number()]))
  .min(2);
export type ActivityPoints = z.infer<typeof ActivityPoints>;

const visitTiming = {
  cacheId: z.number().int().positive(),
  arriveS: z.number().nonnegative(),
  leaveS: z.number().nonnegative(),
  passed: z.boolean(),
};

/** A visit as stored in `activities.stats`. */
export const StoredVisit = z.object({
  ...visitTiming,
  /** The user had already found the cache before the walk started. */
  foundBefore: z.boolean().default(false),
  /** Set by hand; null = worked out from finds and syncs. */
  userOutcome: VisitOutcome.nullable().default(null),
});
export type StoredVisit = z.infer<typeof StoredVisit>;

/** A visit as the API returns it, its outcome resolved. */
export const ActivityVisit = z.object({
  ...visitTiming,
  outcome: ResolvedOutcome,
  outcomeBy: z.enum(["user", "auto"]),
});
export type ActivityVisit = z.infer<typeof ActivityVisit>;

const statsTotals = {
  statsVersion: z.number().int().positive(),
  meters: z.number().nonnegative(),
  seconds: z.number().nonnegative(),
  movingSeconds: z.number().nonnegative(),
  movingKmh: z.number().nonnegative().nullable(),
  stopSeconds: z.number().nonnegative(),
};

/** Stored with each walk (`activities.stats`). */
export const StoredActivityStats = z.object({
  ...statsTotals,
  visits: z.array(StoredVisit),
});
export type StoredActivityStats = z.infer<typeof StoredActivityStats>;

/** A walk's statistics as the API returns them. */
export const ActivityStats = z.object({
  ...statsTotals,
  visits: z.array(ActivityVisit),
});
export type ActivityStats = z.infer<typeof ActivityStats>;

/** What the server knows of a cache now, for {@link resolveVisitOutcome}. */
export interface CacheSyncState {
  /** When the user's find was recorded (ms), null when not found. */
  foundAtMs: number | null;
  /** When the cache's data was last refreshed by an import or sync (ms). */
  dataAtMs: number | null;
}

/** A stop this long at a cache is a search for it (owner, 2026-12-14). */
export const SEARCH_STOP_S = 120;

/**
 * A visit's outcome (owner decisions 2026-12-13/14): set by hand wins; else a
 * walk-by is skipped; a find recorded since the walk began (marked during the
 * walk, or brought in by a later cache / Adventure Lab sync) is found; a cache
 * whose data was synced after the walk with its status unchanged is a
 * didn't-find after a {@link SEARCH_STOP_S} stop (looked for, not found) and
 * skipped after a shorter one or when found before; otherwise it waits for
 * that sync (`pending`). Pure.
 */
export function resolveVisitOutcome(
  v: StoredVisit,
  state: CacheSyncState | undefined,
  walk: { startedAtMs: number; endedAtMs: number },
): { outcome: ResolvedOutcome; outcomeBy: "user" | "auto" } {
  if (v.userOutcome) return { outcome: v.userOutcome, outcomeBy: "user" };
  const auto = (outcome: ResolvedOutcome) =>
    ({ outcome, outcomeBy: "auto" }) as const;
  if (v.passed) return auto("skipped");
  const foundAt = state?.foundAtMs ?? null;
  if (!v.foundBefore && foundAt !== null && foundAt >= walk.startedAtMs)
    return auto("found");
  const synced = state?.dataAtMs != null && state.dataAtMs > walk.endedAtMs;
  if (!synced) return auto("pending");
  const searched = !v.foundBefore && v.leaveS - v.arriveS >= SEARCH_STOP_S;
  return auto(searched ? "dnf" : "skipped");
}

/** A walk in a list: everything but the track. */
export const ActivitySummary = z.object({
  id: z.guid(),
  tourId: z.guid(),
  name: z.string().nullable(),
  source: ActivitySource,
  startedAt: z.string(),
  endedAt: z.string(),
  stats: ActivityStats,
});
export type ActivitySummary = z.infer<typeof ActivitySummary>;

export const ActivityDetail = ActivitySummary.extend({
  points: ActivityPoints,
});
export type ActivityDetail = z.infer<typeof ActivityDetail>;

/** A saved tour the walk could belong to, best match first. */
export const TourMatch = z.object({
  tourId: z.guid(),
  name: z.string(),
  /** Share of the walk's track within 50 m of the tour's route, 0–1. */
  overlap: z.number().min(0).max(1),
  createdAt: z.string(),
  /** The tour's caches, so the dialog can say which of them the walk visited. */
  cacheIds: z.array(z.number().int().positive()),
});
export type TourMatch = z.infer<typeof TourMatch>;

/** A cache the walk came near, with what the import dialog suggests. */
export const VisitCandidate = z.object({
  cacheId: z.number().int().positive(),
  code: z.string(),
  name: z.string(),
  type: z.string(),
  location: GeoJsonPoint,
  arriveS: z.number().nonnegative(),
  leaveS: z.number().nonnegative(),
  passed: z.boolean(),
  foundByMe: z.boolean(),
  /** What the outcome is now (usually `pending` until the next sync). */
  outcome: ResolvedOutcome,
});
export type VisitCandidate = z.infer<typeof VisitCandidate>;

/** `POST /activities/preview`: the parsed walk; nothing is stored. */
export const ActivityPreview = z.object({
  name: z.string().nullable(),
  startedAt: z.string(),
  endedAt: z.string(),
  points: ActivityPoints,
  meters: z.number().nonnegative(),
  seconds: z.number().nonnegative(),
  movingKmh: z.number().nonnegative().nullable(),
  matches: z.array(TourMatch),
  visits: z.array(VisitCandidate),
});
export type ActivityPreview = z.infer<typeof ActivityPreview>;

export const VisitOutcomeInput = z.object({
  cacheId: z.number().int().positive(),
  outcome: VisitOutcome,
});

/**
 * The form fields of `POST /activities` next to the file: the tour to add the
 * walk to (absent → a new ad hoc tour made from the walk) and, optionally,
 * outcomes set by hand (the rest follow the user's finds and syncs).
 */
export const CreateActivityFields = z.object({
  tourId: z.guid().optional(),
  outcomes: z.array(VisitOutcomeInput).max(500).default([]),
});
export type CreateActivityFields = z.infer<typeof CreateActivityFields>;

/**
 * `PATCH /activities/:id`: move to another tour and/or set outcomes by hand —
 * `auto` hands a cache back to the finds-and-syncs rule.
 */
export const UpdateActivityInput = z.object({
  tourId: z.guid().optional(),
  outcomes: z
    .array(
      z.object({
        cacheId: z.number().int().positive(),
        outcome: z.union([VisitOutcome, z.literal("auto")]),
      }),
    )
    .max(500)
    .optional(),
});
export type UpdateActivityInput = z.infer<typeof UpdateActivityInput>;

/** Response of `POST /activities`. */
export const CreatedActivity = z.object({
  activity: ActivitySummary,
  /** True when the walk made a new ad hoc tour. */
  tourCreated: z.boolean(),
});
export type CreatedActivity = z.infer<typeof CreatedActivity>;

/** Seconds as "1 h 05 min" / "12 min". */
export function formatDuration(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}
