// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from "zod";
import { GeoJsonLineString, GeoJsonPoint } from "../geo/index.js";
import { StoredPlan } from "./stored-plan.js";

/**
 * Why a saved tour's cache can no longer be visited as planned (ADR-0056):
 * `archived` by its owner, `missing` from the user's data altogether, or only
 * temporarily `disabled`. Computed on read against the user's caches.
 */
export const TourCacheStatus = z.enum(["archived", "missing", "disabled"]);
export type TourCacheStatus = z.infer<typeof TourCacheStatus>;

export const UnavailableTourCache = z.object({
  id: z.number().int(),
  status: TourCacheStatus,
});
export type UnavailableTourCache = z.infer<typeof UnavailableTourCache>;

/** A saved tour's caches that aren't available, in tour order; usually []. */
const UnavailableCaches = z.array(UnavailableTourCache).default([]);

/** Caches gone for good (archived or missing), not just disabled. */
export function deadTourCaches(
  unavailable: readonly UnavailableTourCache[],
): UnavailableTourCache[] {
  return unavailable.filter((u) => u.status !== "disabled");
}

/**
 * A tour not walked yet with archived or missing caches should be updated
 * (replanned without them) or deleted (ADR-0056). A walked tour is kept as
 * walked; disabled caches alone only get a note — they often come back.
 */
export function tourNeedsUpdate(t: {
  walkCount: number;
  /** Optional: a tour cached offline before this field existed has none. */
  unavailableCaches?: readonly UnavailableTourCache[];
}): boolean {
  return (
    t.walkCount === 0 && deadTourCaches(t.unavailableCaches ?? []).length > 0
  );
}

/**
 * Lean footprint for the planner-map background layer (Feature 1, `GET
 * /tours/footprints`): just enough to draw each saved tour's routed loop as a
 * dim dashed polyline and open it on click. `geometry` is a simplified
 * (`ST_Simplify`) LineString — kept off {@link SavedTourSummary} so the My
 * Tours list stays geometry-free.
 */
export const SavedTourFootprint = z.object({
  id: z.guid(),
  name: z.string(),
  geometry: GeoJsonLineString,
  /**
   * The tour's caches, so the map can badge them and say which saved tour a
   * cache is in (ADR-0047). Defaults to [] so a newer client still parses an
   * older API's footprints during a deploy.
   */
  cacheIds: z.array(z.number().int()).default([]),
  /**
   * Imported walks of this tour (FR-A2), so the map can show only the tours
   * still to walk, or only the walked ones (FR-M16). Same count as the
   * summary's `walkCount`; defaults to 0 for an older API.
   */
  walkCount: z.number().int().nonnegative().default(0),
  /** The tour's unavailable caches (ADR-0056): the pin warns when it needs an update. */
  unavailableCaches: UnavailableCaches,
});
export type SavedTourFootprint = z.infer<typeof SavedTourFootprint>;

/**
 * Lean per-tour row for `GET /tours` (FR-P2.1) — enough to render the My Tours
 * list without shipping the full plan. Sorted `created_at desc` by the server.
 */
export const SavedTourSummary = z.object({
  // z.guid() (loose), not z.uuid(): consistent with the rest of the codebase
  // — zod 4's z.uuid() is RFC-strict; z.guid() matches zod 3's old
  // z.string().uuid() semantics. gen_random_uuid() values pass either way.
  id: z.guid(),
  name: z.string(),
  totalMeters: z.number().nonnegative(),
  totalSeconds: z.number().nonnegative(),
  cacheCount: z.number().int().nonnegative(),
  /** True once a share link has been minted (M6-δ). Always false in M6-γ. */
  isShared: z.boolean(),
  /**
   * True once a map snapshot has been captured (FR-W4). The image itself is
   * served as binary from `GET /tours/:id/preview`; this flag tells the client
   * whether to render the thumbnail / offline basemap or to backfill it.
   */
  hasPreview: z.boolean(),
  /**
   * The tour's start anchor (`start_point` column) — lets the My Tours list show
   * "X km away" and sort by proximity from the user's current location, computed
   * client-side (the position never leaves the device). Mirrors the same field on
   * the detail.
   */
  startPoint: GeoJsonPoint,
  /**
   * "planned" (saved from the planner) or "adhoc" (made from an imported walk
   * that matched no tour, ADR-0044). Defaults keep an older API parseable.
   */
  origin: z.enum(["planned", "adhoc"]).default("planned"),
  /** Imported walks of this tour (FR-A2). */
  walkCount: z.number().int().nonnegative().default(0),
  /**
   * Days with a walk of this tour: one outing per day, however many
   * recordings (a second device, a restarted recording).
   */
  walkedDays: z.number().int().nonnegative().default(0),
  /** Start of the latest imported walk; null when never walked. */
  lastWalkedAt: z.string().nullable().default(null),
  /**
   * The tour's caches that are archived, gone from the user's data, or
   * disabled (ADR-0056), in tour order. Empty when all are available.
   */
  unavailableCaches: UnavailableCaches,
  createdAt: z.string(),
});
export type SavedTourSummary = z.infer<typeof SavedTourSummary>;

/**
 * Full detail for `POST /tours` (the just-saved tour) and `GET /tours/:id`
 * (FR-P2.2). Carries the StoredPlan so the client re-renders the loop without
 * re-planning. `startPoint` is inherited from the summary; `parkingPoint` and the
 * full `plan` (geometry/totals/legs) are detail-only.
 */
export const SavedTourDetail = SavedTourSummary.extend({
  parkingPoint: GeoJsonPoint.nullable(),
  plan: StoredPlan,
});
export type SavedTourDetail = z.infer<typeof SavedTourDetail>;
