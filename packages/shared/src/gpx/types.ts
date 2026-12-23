// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from "zod";
import { LngLat } from "../geo/index.js";
import { CacheType, WaypointType } from "../caches/index.js";

export const ParsedAttribute = z.object({
  id: z.number().int().positive(),
  positive: z.boolean(),
});
export type ParsedAttribute = z.infer<typeof ParsedAttribute>;

export const ParsedCache = z.object({
  sourceId: z.string(),
  code: z.string(),
  type: CacheType,
  name: z.string(),
  location: LngLat,
  difficulty: z.number().min(1).max(5).nullable(),
  terrain: z.number().min(1).max(5).nullable(),
  size: z.string().nullable(),
  archived: z.boolean(),
  /**
   * Temporarily disabled by the cache owner (Groundspeak GPX:
   * `available="False"` while `archived="False"`). Distinct from
   * archived — disabled caches may come back; archived ones are
   * permanently gone. The map renders disabled with a "Z" overlay
   * (matching the geocaching.com convention) at 50 % opacity.
   */
  disabled: z.boolean(),
  attributes: z.array(ParsedAttribute),
  /**
   * FR-SF8 description-keyword hints — multilingual scan over the
   * cache's short+long description text. Each entry is a stable key
   * from `DESCRIPTION_HINTS` (e.g. `"fishingRod"`). Defaults to `[]`
   * when the parser couldn't extract description text.
   */
  descriptionHints: z.array(z.string()).default([]),
  /**
   * The cache's hint (`<groundspeak:encoded_hints>`, plain text in the export;
   * geocaching.com only shows it ROT13-encoded). `null` when the file has the
   * element but no hint; absent when the file has no hint element at all, so
   * an import of such a file leaves a stored hint alone.
   */
  hint: z.string().nullable().optional(),
  /**
   * Adventure Lab deep-link GUID, parsed from a stage `<wpt>`'s
   * `<url>https://labs.geocaching.com/goto/<guid></url>`. Shared by every
   * stage of one Adventure → both a grouping key and the source of the
   * "open in Adventure Lab" link. `null` for ordinary caches (their `<url>`,
   * if any, points at a geocaching.com listing, which this never matches).
   */
  adventureId: z.string().nullable().default(null),
  /**
   * 1-based stage position within the Adventure (Lab2Gpx `<urlname>` `S{n}`
   * prefix). `null` for ordinary caches. Drives "Stage N of M" + the numbered
   * map label.
   */
  stageSequence: z.number().int().positive().nullable().default(null),
  /**
   * Total stages in the Adventure (Lab2Gpx `<lab2gpx:stagesTotal>`). The "M" in
   * "Stage N of M" and the denominator for tour completion. `null` for ordinary
   * caches.
   */
  stageTotal: z.number().int().positive().nullable().default(null),
  /**
   * True when this stage belongs to a *linear* Adventure Lab — one whose stages
   * must be completed in `stageSequence` order. Parsed from the `[L] ` prefix
   * Lab2Gpx's `mark` mode prepends to a linear adventure's `<groundspeak:name>`
   * (the GC `IsLinear` flag). `false` for a random-order AL stage, `null` for
   * ordinary caches. Drives the solver's stage-ordering constraint.
   */
  adventureSequential: z.boolean().nullable().default(null),
  /**
   * True when the source GPX marked this cache as found — `<sym>…Found</sym>`.
   * For Adventure Lab stages this is Lab2Gpx's per-stage completion (only when
   * fetched with a userGuid); the AL enrichment path crosses these off (FR-I19).
   * The ordinary upload path ignores it (it uses the My-Finds / markAsFound
   * flow), so this never changes regular-PQ behaviour. Defaults to false.
   */
  found: z.boolean().default(false),
});
export type ParsedCache = z.infer<typeof ParsedCache>;

export const ParsedWaypoint = z.object({
  parentCode: z.string(),
  type: WaypointType,
  name: z.string(),
  location: LngLat,
  note: z.string().nullable(),
});
export type ParsedWaypoint = z.infer<typeof ParsedWaypoint>;

/**
 * Per-upload statistics surfaced on the upload response (FR-I11).
 * Drives the "what just happened" summary block the web dropzone
 * shows after a successful upload.
 */
/**
 * A skipped cache counts as outdated when the copy already stored is at
 * least this much newer than the uploaded file (FR-I11). Shorter gaps are
 * overlapping Pocket Queries of one run or one day, not old data.
 */
export const OUTDATED_AFTER_HOURS = 24;

export const UploadStats = z.object({
  /** Distinct cache count from the upload (sum of all `byType` values). */
  total: z.number().int().nonnegative(),
  /** Counts per cache type (Traditional / Multi / Mystery / …). Keys are CacheType strings. */
  byType: z.record(z.string(), z.number().int().nonnegative()),
  /** Caches whose `available="False"` (temporarily disabled by the owner). */
  disabled: z.number().int().nonnegative(),
  /** Caches whose `archived="True"` (permanently gone). */
  archived: z.number().int().nonnegative(),
  /** Inserted: this upload created the row. */
  new: z.number().int().nonnegative(),
  /** Updated: an existing row was overwritten with this upload's values. */
  updated: z.number().int().nonnegative(),
  /**
   * Skipped: an existing row had a newer `source_exported_at` than
   * this upload's `<gpx><time>`, so the upsert was a no-op for it
   * (FR-I10 staleness guard). Usually overlap: the cache is also in a
   * Pocket Query generated later (often seconds later, in the same run).
   */
  stale: z.number().int().nonnegative(),
  /**
   * The part of `stale` where the kept copy is at least
   * `OUTDATED_AFTER_HOURS` newer than this file: the file itself is old,
   * and a fresh Pocket Query would be needed to update these caches.
   */
  outdated: z.number().int().nonnegative().default(0),
  /** PQ generation timestamp from `<gpx><time>`; null if absent. */
  exportedAt: z.iso.datetime({ offset: true }).nullable(),
  /**
   * ADR-0058: caches around this pocket query's area that newer imports keep
   * leaving out. `removed` were deleted (nothing of the user's held them);
   * `marked` were newly marked probably archived and kept hidden (a saved
   * tour, a walk or solved coordinates hold them). Zero for My Finds,
   * solved-coordinate and Adventure Lab files.
   */
  probablyArchived: z
    .object({
      marked: z.number().int().nonnegative(),
      removed: z.number().int().nonnegative(),
    })
    .default({ marked: 0, removed: 0 }),
});
export type UploadStats = z.infer<typeof UploadStats>;

/** Response of `POST /gpx/upload` (and per member of a zip upload). */
export const GpxUploadResult = z.object({
  uploadId: z.string(),
  /** New + updated (excludes stale). */
  cachesUpserted: z.number().int().nonnegative(),
  waypointsInserted: z.number().int().nonnegative(),
  findsRecorded: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
  /** FR-I11 — drives the "what just happened" summary. */
  stats: UploadStats,
  /** Auto-detected Groundspeak "My Finds" PQ (FR-I7). */
  myFinds: z.boolean(),
  /**
   * FR-I12 — this byte-identical file was already uploaded by the same owner
   * and processing was skipped; `uploadId` points at the existing upload and
   * all counts are zero. Re-submit with `force` to process it anyway.
   */
  duplicate: z.boolean(),
});
export type GpxUploadResult = z.infer<typeof GpxUploadResult>;

/**
 * One GPX member of a `POST /gpx/upload-zip` (FR-I21), in the order the
 * server processed it: cache files first, then waypoint files.
 */
export const GpxZipMemberResult = z.object({
  /** Base name inside the zip; also the stored upload's filename. */
  name: z.string(),
  kind: z.enum(["caches", "waypoints", "rejected"]),
  status: z.enum(["done", "error", "rejected"]),
  /** Set when `status` is `done`. */
  result: GpxUploadResult.nullable(),
  /** Why it failed (`error`) or wasn't imported (`rejected`). */
  message: z.string().nullable(),
});
export type GpxZipMemberResult = z.infer<typeof GpxZipMemberResult>;

export const GpxZipUploadResult = z.object({
  files: z.array(GpxZipMemberResult),
});
export type GpxZipUploadResult = z.infer<typeof GpxZipUploadResult>;

export const ParsedGpx = z.object({
  caches: z.array(ParsedCache),
  waypoints: z.array(ParsedWaypoint),
  warnings: z.array(z.string()),
  /**
   * The `<gpx><time>` of the source file — when Groundspeak generated
   * the Pocket Query. `null` when the GPX had no top-level `<time>`
   * (rare; tolerable — staleness guard treats null as "always allow").
   * The upsert path copies this onto each cache's `source_exported_at`.
   */
  exportedAt: z.iso.datetime({ offset: true }).nullable(),
  /**
   * True when the source is a Groundspeak "My Finds" Pocket Query —
   * detected from the top-level `<gpx><name>My Finds Pocket Query</name>`
   * that geocaching.com stamps on the My-Finds export. The ingest path
   * uses this to mark every cache in the upload as found automatically,
   * so the user doesn't have to flag it manually.
   */
  isMyFinds: z.boolean(),
});
export type ParsedGpx = z.infer<typeof ParsedGpx>;
