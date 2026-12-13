// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Walked activities ("walks" in the UI): an imported walk, its statistics and
// the tour it belongs to (FR-A1–FR-A5, ADR-0044).

import { z } from "zod";
import { GeoJsonPoint } from "../geo/index.js";

export * from "./track.js";
export * from "./stats.js";

export const ActivitySource = z.enum(["gpx", "fit", "device"]);
export type ActivitySource = z.infer<typeof ActivitySource>;

/** What the user says happened at a cache on the walk. */
export const VisitOutcome = z.enum(["found", "dnf", "skipped"]);
export type VisitOutcome = z.infer<typeof VisitOutcome>;

/** [tOffsetS, lng, lat] — seconds since the walk's start. */
export const ActivityPoints = z
  .array(z.tuple([z.number().nonnegative(), z.number(), z.number()]))
  .min(2);
export type ActivityPoints = z.infer<typeof ActivityPoints>;

export const ActivityVisit = z.object({
  cacheId: z.number().int().positive(),
  arriveS: z.number().nonnegative(),
  leaveS: z.number().nonnegative(),
  passed: z.boolean(),
  outcome: VisitOutcome,
});
export type ActivityVisit = z.infer<typeof ActivityVisit>;

/** Stored with each walk (`activities.stats`). */
export const ActivityStats = z.object({
  statsVersion: z.number().int().positive(),
  meters: z.number().nonnegative(),
  seconds: z.number().nonnegative(),
  movingSeconds: z.number().nonnegative(),
  movingKmh: z.number().nonnegative().nullable(),
  stopSeconds: z.number().nonnegative(),
  visits: z.array(ActivityVisit),
});
export type ActivityStats = z.infer<typeof ActivityStats>;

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
  suggested: VisitOutcome,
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
 * walk to (absent → a new ad hoc tour made from the walk) and the outcomes the
 * user set (a visited cache left out keeps its suggested outcome).
 */
export const CreateActivityFields = z.object({
  tourId: z.guid().optional(),
  outcomes: z.array(VisitOutcomeInput).max(500).default([]),
});
export type CreateActivityFields = z.infer<typeof CreateActivityFields>;

/** `PATCH /activities/:id`: move to another tour and/or change outcomes. */
export const UpdateActivityInput = z.object({
  tourId: z.guid().optional(),
  outcomes: z.array(VisitOutcomeInput).max(500).optional(),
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
