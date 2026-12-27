// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from "zod";
import { LngLat } from "../geo/index.js";

/**
 * User-triggered Adventure Lab sync for the current area (FR-I19). Refreshes
 * every Adventure Lab in the area from Lab2Gpx — new/archived/moved stages — and,
 * when the user has set their Geocaching GUID, crosses off completed stages. Runs
 * as a background job (the whole-area Lab2Gpx fetch is too heavy for a request),
 * so the client polls {@link AdventureLabSyncStatus} for progress.
 */
export const AdventureLabSyncRequest = z.object({
  center: LngLat,
  radiusM: z.number().int().positive().max(50_000),
});
export type AdventureLabSyncRequest = z.infer<typeof AdventureLabSyncRequest>;

export const AdventureLabSyncResponse = z.object({
  /** BullMQ job id — poll `GET /adventure-labs/sync/:jobId`. */
  jobId: z.string(),
});
export type AdventureLabSyncResponse = z.infer<typeof AdventureLabSyncResponse>;

/** Coarse lifecycle phases surfaced to the user while the sync job runs. */
export const AdventureLabSyncPhase = z.enum([
  "queued",
  "fetching",
  "importing",
  "completion",
  "done",
  "failed",
]);
export type AdventureLabSyncPhase = z.infer<typeof AdventureLabSyncPhase>;

/**
 * Why a sync isn't complete. `area_not_reached`: the request ceiling was
 * reached or a part failed, so a smaller area or another update helps.
 * `account_full`: new stages didn't fit in the account (FR-I25). That one is
 * given when both are true, because then neither would help.
 */
export const AdventureLabIncompleteReason = z.enum([
  "area_not_reached",
  "account_full",
]);
export type AdventureLabIncompleteReason = z.infer<
  typeof AdventureLabIncompleteReason
>;

/**
 * Progress snapshot for a sync job. `phase` drives the user-visible status line;
 * the count fields are populated once the job completes. `error` is a friendly
 * message on failure.
 */
export const AdventureLabSyncStatus = z.object({
  phase: AdventureLabSyncPhase,
  /** Stages upserted (new + refreshed). Present once done. */
  importedCaches: z.number().int().nonnegative().nullable().default(null),
  /** Completed stages crossed off (0 when no GC GUID is set). Present once done. */
  crossedOff: z.number().int().nonnegative().nullable().default(null),
  error: z.string().nullable().default(null),
  /**
   * Lab2Gpx requests made so far / planned so far (FR-I22: a big area is split
   * into smaller circles, fetched one at a time). Null before the first one.
   */
  requestsDone: z.number().int().nonnegative().nullable().default(null),
  requestsTotal: z.number().int().nonnegative().nullable().default(null),
  /**
   * Once done: whether the whole area was fetched and stored. Null while
   * running.
   */
  complete: z.boolean().nullable().default(null),
  /** Set when `complete` is false. */
  incompleteReason: AdventureLabIncompleteReason.nullable().default(null),
});
export type AdventureLabSyncStatus = z.infer<typeof AdventureLabSyncStatus>;

/**
 * Adventure Lab sync coverage of an area (FR-I22, ADR-0049): how much of the
 * circle the user's area syncs fully fetched within the last
 * {@link AL_SYNC_FRESH_DAYS} days. Drives the "Adventure Labs here not updated"
 * signal.
 */
export const AdventureLabCoverageQuery = z.object({
  center: LngLat,
  radiusM: z.number().positive().max(50_000),
});
export type AdventureLabCoverageQuery = z.infer<
  typeof AdventureLabCoverageQuery
>;

export const AdventureLabCoverage = z.object({
  /** False when Adventure Lab sync is off on this server: no signal then. */
  enabled: z.boolean(),
  /** Share (0–1) of the area covered by syncs within the window. */
  coveredFraction: z.number().min(0).max(1),
  /** Latest sync touching the area (any age still kept), ISO; null if none. */
  lastSyncedAt: z.string().nullable(),
  /** The window, in days. */
  windowDays: z.number().int().positive(),
});
export type AdventureLabCoverage = z.infer<typeof AdventureLabCoverage>;

/** A lab sync older than this no longer counts as covering an area. */
export const AL_SYNC_FRESH_DAYS = 14;
/** An area is up to date for Adventure Labs when at least this share is covered. */
export const AL_COVERED_ENOUGH = 0.75;
