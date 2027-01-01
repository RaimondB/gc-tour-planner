// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  AdventureLabWalkingStatus,
  type PrecomputeKind,
  PrecomputeSummary,
  type RetriggerOneRequest,
  type RetriggerStaleRequest,
  RetriggerStaleResponse,
  StaleCacheListResponse,
} from "@gctp/shared/admin";
import {
  AdventureLabCoverage,
  type AdventureLabSyncRequest,
  AdventureLabSyncResponse,
  AdventureLabSyncStatus,
} from "@gctp/shared/adventure-labs";
import {
  AuthUser,
  type LoginInput,
  ProfileResponse,
  type RegisterInput,
  type SetPasswordInput,
  type UpdateProfileInput,
} from "@gctp/shared/auth";
import {
  CacheDTO,
  CachesByIdsResponse,
  CachesSummaryResponse,
  type CachesQuery,
  MAX_CACHES_BY_IDS,
} from "@gctp/shared/caches";
import {
  ActivityDetail,
  ActivityPreview,
  CreatedActivity,
  TourOuting,
  type VisitOutcome,
} from "@gctp/shared/activities";
import {
  GarminConnection,
  SyncResult as GarminSyncResult,
  type GarminConnectInput,
} from "@gctp/shared/garmin";
import type { BoundingBox } from "@gctp/shared/geo";
import { FreshnessGrid } from "@gctp/shared/caches";
import { DensityGrid, type DensityGridInput } from "@gctp/shared/tours";
import {
  GpxZipUploadResult,
  type GpxUploadResult,
  type LatestImport,
} from "@gctp/shared/gpx";
import { LanduseResponse, type LanduseKind } from "@gctp/shared/landuse";
import { LanduseProfilesResponse } from "@gctp/shared/landuse-profiles";
import { WalkReplanResult, type WalkReplanInput } from "@gctp/shared/walks";
import {
  RouteProfile,
  RouteProfilesResponse,
  type SaveRouteProfileInput,
} from "@gctp/shared/route-profiles";
import { Leg } from "@gctp/shared/routing";
import { DeviceList, type ApproveDeviceInput } from "@gctp/shared/devices";
import {
  AdminRegionRequests,
  Coverage,
  RegionRequestCreated,
  type MarkNotifiedInput,
  type RegionRequestInput,
} from "@gctp/shared/region-requests";
import {
  ConsentList,
  PolicyFacts,
  type ConsentPurpose,
  type DeleteAccountInput,
} from "@gctp/shared/privacy";
import {
  ParkingFacilitiesResponse,
  type ParkingAccessChip,
  type ParkingFeeFilter,
} from "@gctp/shared/parking-facilities";
import {
  ClusterCandidatesResponse,
  type ExplainClusterInput,
  ExplainClusterResponse,
  type AugmentClusterInput,
  AugmentClusterResult,
  type ParkingOptionsRequest,
  ParkingOptionsResponse,
  type PlanInput,
  type PlanLoopInput,
  PlanResult,
  type PurgeBogusInput,
  PurgeBogusResponse,
  type SaveTourInput,
  SavedTourDetail,
  SavedTourFootprint,
  SavedTourSummary,
  ShareResponse,
  SharedTour,
  type TestRouteInput,
  TestRouteResponse,
  type ViaRouteInput,
  ViaRouteResponse,
  type WalkingGraphInput,
  WalkingGraphResponse,
} from "@gctp/shared/tours";
import { z } from "zod";
import {
  accountEpoch,
  assertSameEpoch,
  STORED_HEADER,
  ACCOUNT_HEADER,
} from "./account-epoch.js";

/**
 * Hand-written typed client. The OpenAPI-generated client lands once the API
 * surface stabilizes; in the meantime, parse responses through the shared zod
 * schemas so a server change that breaks the wire surface fails loudly here.
 *
 * All paths are relative — Vite's dev server proxies /api → http://localhost:3030
 * (see vite.config.ts). The built static bundle calls the same prefix; deploy
 * the API behind a reverse proxy that strips /api in production.
 */
const BASE = "/api";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
    /** Seconds the server asks to wait (Retry-After), when it says so. */
    readonly retryAfterS?: number,
  ) {
    super(`${status} ${url}: ${body.slice(0, 200)}`);
  }
}

/** What the server said in an error's JSON body, as far as it said so. */
export function errorDetails(err: ApiError): {
  code: string | null;
  message: string | null;
} {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  try {
    const body = JSON.parse(err.body) as {
      code?: unknown;
      message?: unknown;
    } | null;
    return { code: text(body?.code), message: text(body?.message) };
  } catch {
    // Not JSON: from something in front of the API.
    return { code: null, message: null };
  }
}

/**
 * The server's words for the user, when it refused a file for a reason they can
 * act on: a 400, or a 429 with a code (FR-I25). Null for every other error.
 */
export function refusalText(err: ApiError): string | null {
  const { code, message } = errorDetails(err);
  return err.status === 400 || (err.status === 429 && code !== null)
    ? message
    : null;
}

/**
 * No answer came (`fetch` then throws a TypeError), or the server itself
 * failed. Its text is of no use to the user; trying again may be.
 */
export function serverUnavailable(err: unknown): boolean {
  return (
    err instanceof TypeError || (err instanceof ApiError && err.status >= 500)
  );
}

/**
 * Set by the app shell (AuthProvider) to centralise the 401 → /login redirect
 * (auth design §12). Invoked for any authenticated request that comes back 401 —
 * EXCEPT the `/auth/*` endpoints, where a 401 is an expected outcome (anonymous
 * `/auth/me`, bad-credentials `/auth/login`) the caller handles itself rather
 * than bouncing the user.
 */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

/** Non-httpOnly CSRF cookie + the header it's echoed in (double-submit, §4). */
const CSRF_COOKIE = "csrf";
const CSRF_HEADER = "X-CSRF-Token";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Read a non-httpOnly cookie by name. Returns null in non-browser test envs. */
function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  for (const part of document.cookie.split("; ")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq) === name) {
      return decodeURIComponent(part.slice(eq + 1));
    }
  }
  return null;
}

async function request<T>(
  path: string,
  init?: RequestInit,
  onAnswer?: (res: Response) => void,
): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const headers = new Headers(init?.headers);
  // Double-submit CSRF: echo the readable `csrf` cookie on state-changing calls.
  // GETs are exempt server-side, so don't bother attaching the header there.
  if (MUTATING_METHODS.has(method)) {
    const token = readCookie(CSRF_COOKIE);
    if (token) headers.set(CSRF_HEADER, token);
  }
  const epoch = accountEpoch();
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers,
    // Carry the httpOnly `sid` session cookie on every call. Same-origin in
    // prod (the reverse proxy serves API + app under one origin); cross-origin
    // in dev, where Vite proxies /api → the API and `include` is required.
    credentials: "include",
  });
  const text = await res.text();
  // An answer for an earlier account is neither used nor a sign-out.
  assertSameEpoch(epoch);
  onAnswer?.(res);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/auth/")) {
      onUnauthorized?.();
    }
    const retryAfterS = Number(res.headers.get("Retry-After")) || undefined;
    throw new ApiError(res.status, path, text, retryAfterS);
  }
  return text ? (JSON.parse(text) as T) : (undefined as T);
}

export interface ListCachesParams {
  center: [number, number];
  radiusM: number;
  types?: CachesQuery["types"];
  attributes?: CachesQuery["attributes"];
  excludeFound?: boolean;
  contexts?: readonly LanduseKind[];
  /** FR-I10 — include caches the owner has temporarily disabled. Default false. */
  includeDisabled?: boolean;
  /** FR-I10 — include archived caches. Default false. */
  includeArchived?: boolean;
  /** Exclude Mystery caches that have no solved coordinate. Default false. */
  solvedMysteriesOnly?: boolean;
  /** FR-SF2 Multi sub-type filter ("all" = no narrowing). Server-side. */
  multiSubtype?: CachesQuery["multiSubtype"];
  /** FR-SF6 — hide caches requiring special equipment. Server-side. */
  hideToolCaches?: boolean;
  /** D/T range (ADR-0039); omit for no filter. */
  difficulty?: CachesQuery["difficulty"];
  terrain?: CachesQuery["terrain"];
}

export async function listCaches(
  params: ListCachesParams,
  signal?: AbortSignal,
) {
  const search = new URLSearchParams();
  search.set("lng", String(params.center[0]));
  search.set("lat", String(params.center[1]));
  search.set("radiusM", String(params.radiusM));
  for (const t of params.types ?? []) search.append("types", t);
  if (params.attributes && params.attributes.length > 0) {
    search.set("attributes", JSON.stringify(params.attributes));
  }
  if (params.excludeFound) search.set("excludeFound", "true");
  for (const c of params.contexts ?? []) search.append("contexts", c);
  if (params.includeDisabled) search.set("includeDisabled", "true");
  if (params.includeArchived) search.set("includeArchived", "true");
  if (params.solvedMysteriesOnly) search.set("solvedMysteriesOnly", "true");
  if (params.multiSubtype && params.multiSubtype !== "all")
    search.set("multiSubtype", params.multiSubtype);
  if (params.hideToolCaches) search.set("hideToolCaches", "true");
  if (params.difficulty) {
    search.set("minDifficulty", String(params.difficulty.min));
    search.set("maxDifficulty", String(params.difficulty.max));
  }
  if (params.terrain) {
    search.set("minTerrain", String(params.terrain.min));
    search.set("maxTerrain", String(params.terrain.max));
  }
  const raw = await request<unknown>(`/caches?${search.toString()}`, {
    signal,
  });
  return CachesSummaryResponse.parse(raw);
}

/**
 * Lean summaries of specific caches by id, whatever the search circle and
 * filters: the stops and skipped caches of a plan that the search didn't
 * return, so the route can draw them. Owner-scoped server-side. Asked in parts:
 * a plan can leave out more caches than one request may name.
 */
export async function listCachesByIds(
  ids: readonly number[],
  signal?: AbortSignal,
): Promise<CachesByIdsResponse> {
  const parts: string[] = [];
  for (let i = 0; i < ids.length; i += MAX_CACHES_BY_IDS)
    parts.push(ids.slice(i, i + MAX_CACHES_BY_IDS).join(","));
  const answers = await Promise.all(
    parts.map(async (part) =>
      CachesByIdsResponse.parse(
        await request<unknown>(`/caches/by-ids?ids=${part}`, { signal }),
      ),
    ),
  );
  return { caches: answers.flatMap((a) => a.caches) };
}

/**
 * Full detail for a single cache — the popup-only fields (`difficulty`,
 * `terrain`, `attributeIds`, `descriptionHints`, …) that the lean `/caches`
 * list omits. Fetched lazily when a cache popup opens. Owner-scoped server-side.
 */
export async function fetchCacheDetail(id: number) {
  const raw = await request<unknown>(`/caches/${id}`);
  return CacheDTO.parse(raw);
}

export interface ListLanduseParams {
  bbox: BoundingBox;
  kinds?: readonly LanduseKind[];
}

export async function listLanduse(params: ListLanduseParams) {
  const search = new URLSearchParams();
  search.set("minLng", String(params.bbox.minLng));
  search.set("minLat", String(params.bbox.minLat));
  search.set("maxLng", String(params.bbox.maxLng));
  search.set("maxLat", String(params.bbox.maxLat));
  for (const k of params.kinds ?? []) search.append("kinds", k);
  const raw = await request<unknown>(`/landuse?${search.toString()}`);
  return LanduseResponse.parse(raw);
}

export interface ListParkingFacilitiesParams {
  bbox: BoundingBox;
  access?: readonly ParkingAccessChip[];
  fee?: ParkingFeeFilter;
}

export async function listParkingFacilities(
  params: ListParkingFacilitiesParams,
) {
  const search = new URLSearchParams();
  search.set("minLng", String(params.bbox.minLng));
  search.set("minLat", String(params.bbox.minLat));
  search.set("maxLng", String(params.bbox.maxLng));
  search.set("maxLat", String(params.bbox.maxLat));
  for (const a of params.access ?? []) search.append("access", a);
  if (params.fee && params.fee !== "any") search.set("fee", params.fee);
  const raw = await request<unknown>(
    `/parking-facilities?${search.toString()}`,
  );
  return ParkingFacilitiesResponse.parse(raw);
}

export async function listLanduseProfiles() {
  const raw = await request<unknown>("/landuse-profiles");
  return LanduseProfilesResponse.parse(raw);
}

/** Route profiles visible to the caller: system presets first, then own (FR-T19). */
export async function listRouteProfiles(): Promise<RouteProfile[]> {
  const raw = await request<unknown>("/route-profiles");
  return RouteProfilesResponse.parse(raw).profiles;
}

export async function createRouteProfile(
  input: SaveRouteProfileInput,
): Promise<RouteProfile> {
  const raw = await request<unknown>("/route-profiles", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return RouteProfile.parse(raw);
}

export async function updateRouteProfile(
  id: string,
  input: SaveRouteProfileInput,
): Promise<RouteProfile> {
  const raw = await request<unknown>(`/route-profiles/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return RouteProfile.parse(raw);
}

export async function deleteRouteProfile(id: string): Promise<void> {
  await request<void>(`/route-profiles/${id}`, { method: "DELETE" });
}

/**
 * Replan an ad-hoc walk (FR-T18, ADR-0040). Stateless: the whole walk goes in
 * the body, including the position (used for this request only).
 */
export async function replanWalk(
  input: WalkReplanInput,
  signal?: AbortSignal,
): Promise<WalkReplanResult> {
  const raw = await request<unknown>("/walks/replan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  return WalkReplanResult.parse(raw);
}

export type UploadGpxResult = GpxUploadResult;

export interface UploadGpxOptions {
  /** When true, every cache in the upload is also marked as found. */
  markAsFound?: boolean;
  /** FR-I12 — bypass the duplicate-file skip and re-process anyway. */
  force?: boolean;
  /**
   * When true, the file carries the user's SOLVED (corrected) coordinates.
   * Every cache in it is marked solved and its planning location set to the
   * file's coords; the original posted coord is preserved.
   */
  solvedCoordinates?: boolean;
}

export async function uploadGpx(
  file: File,
  opts: UploadGpxOptions = {},
): Promise<UploadGpxResult> {
  const form = new FormData();
  form.append("file", file);
  if (opts.markAsFound) form.append("markAsFound", "true");
  if (opts.force) form.append("force", "true");
  if (opts.solvedCoordinates) form.append("solvedCoordinates", "true");
  return request<UploadGpxResult>("/gpx/upload", {
    method: "POST",
    body: form,
  });
}

/**
 * FR-I21 — upload a Pocket Query zip as-is; the server ingests its GPX
 * members (caches first) and reports per member. `force` isn't offered: a
 * duplicate member is re-sent on its own through `uploadGpx`.
 */
export async function uploadGpxZip(
  zip: Blob,
  filename: string,
  opts: Pick<UploadGpxOptions, "markAsFound" | "solvedCoordinates"> = {},
): Promise<GpxZipUploadResult> {
  const form = new FormData();
  form.append("file", zip, filename);
  if (opts.markAsFound) form.append("markAsFound", "true");
  if (opts.solvedCoordinates) form.append("solvedCoordinates", "true");
  const raw = await request<unknown>("/gpx/upload-zip", {
    method: "POST",
    body: form,
  });
  return GpxZipUploadResult.parse(raw);
}

export function markCacheFound(
  cacheId: number,
  signal?: AbortSignal,
): Promise<{ created: boolean }> {
  return request(`/caches/${cacheId}/finds`, { method: "POST", signal });
}

export function unmarkCacheFound(
  cacheId: number,
  signal?: AbortSignal,
): Promise<{ removed: boolean }> {
  return request(`/caches/${cacheId}/finds`, { method: "DELETE", signal });
}

/**
 * Remove a cache's solved coordinate, reverting its planning location to the
 * posted coord. `cleared: false` when the cache had no solved coordinate.
 */
export function clearSolvedCoordinates(
  cacheId: number,
): Promise<{ cleared: boolean }> {
  return request(`/caches/${cacheId}/solved-coordinates`, { method: "DELETE" });
}

export async function discoverClusters(input: PlanInput) {
  const raw = await request<unknown>("/tours/clusters", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return ClusterCandidatesResponse.parse(raw);
}

export async function planLoop(input: PlanLoopInput) {
  const raw = await request<unknown>("/tours/plan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return PlanResult.parse(raw);
}

export async function augmentClusterLabs(input: AugmentClusterInput) {
  const raw = await request<unknown>("/tours/clusters/augment-labs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return AugmentClusterResult.parse(raw);
}

export async function fetchParkingOptions(input: ParkingOptionsRequest) {
  const raw = await request<unknown>("/tours/parking-options", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return ParkingOptionsResponse.parse(raw);
}

export async function explainSelection(input: ExplainClusterInput) {
  const raw = await request<unknown>("/tours/clusters/explain", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return ExplainClusterResponse.parse(raw);
}

export async function fetchWalkingGraph(input: WalkingGraphInput) {
  const raw = await request<unknown>("/tours/walking-graph", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return WalkingGraphResponse.parse(raw);
}

/**
 * Cache-first OSRM walking leg (route geometry + meters + seconds) between two
 * of the current user's caches. Used by the walking-graph debug overlay to show
 * the real shortest path for a selected edge. Returns `null` when OSRM can't
 * route the pair. First call per pair hits OSRM once; the server persists it to
 * `route_legs`, so repeats are a cheap DB read.
 */
export async function fetchLeg(
  fromId: number,
  toId: number,
  profile = "foot",
): Promise<Leg | null> {
  const raw = await request<unknown>(
    `/routing/leg/${fromId}/${toId}?profile=${profile}`,
  );
  return Leg.nullable().parse(raw);
}

export async function testOsrmRoute(input: TestRouteInput) {
  const raw = await request<unknown>("/tours/route/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return TestRouteResponse.parse(raw);
}

/**
 * Live OSRM `from → via → to` foot route. Throttle on the caller side
 * during a drag interaction and pass an `AbortSignal` so out-of-order
 * responses can be cancelled — the latest dragged position is the only
 * one that should ultimately paint.
 */
export async function fetchViaRoute(
  input: ViaRouteInput,
  signal?: AbortSignal,
) {
  const raw = await request<unknown>("/tours/legs/via-route", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  return ViaRouteResponse.parse(raw);
}

export async function purgeBogusWalkingCells(input: PurgeBogusInput) {
  const raw = await request<unknown>("/tours/walking-graph/purge-bogus", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return PurgeBogusResponse.parse(raw);
}

// ─── Saved tours (M6-γ) ─────────────────────────────────────────────────────

/** Persist the just-planned tour (FR-P1). Returns the saved tour's full detail. */
export async function saveTour(input: SaveTourInput): Promise<SavedTourDetail> {
  const raw = await request<unknown>("/tours", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return SavedTourDetail.parse(raw);
}

/** The caller's saved tours as lean summaries, newest first (FR-P2.1). */
export async function listTours(): Promise<SavedTourSummary[]> {
  const raw = await request<unknown>("/tours");
  return z.array(SavedTourSummary).parse(raw);
}

/** Lean footprints of the caller's saved tours for the planner-map layer (Feature 1). */
export async function listTourFootprints(): Promise<SavedTourFootprint[]> {
  const raw = await request<unknown>("/tours/footprints");
  return z.array(SavedTourFootprint).parse(raw);
}

/** Open one saved tour in full detail so it re-renders without replanning (FR-P2.2). */
export async function getTour(
  id: string,
  signal?: AbortSignal,
): Promise<SavedTourDetail> {
  const raw = await request<unknown>(`/tours/${id}`, { signal });
  return SavedTourDetail.parse(raw);
}

/** Rename a saved tour (FR-P2.3). */
export async function renameTour(
  id: string,
  name: string,
  signal?: AbortSignal,
): Promise<SavedTourDetail> {
  const raw = await request<unknown>(`/tours/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
    signal,
  });
  return SavedTourDetail.parse(raw);
}

/**
 * Overwrite an existing tour in place with a re-planned / edited route
 * (FR-P2.4). Same body shape as {@link saveTour}; the server re-derives the
 * snapshot, preserves the tour's share link and drops the thumbnail, which shows
 * the old route.
 */
export async function updateTour(
  id: string,
  input: SaveTourInput,
): Promise<SavedTourDetail> {
  const raw = await request<unknown>(`/tours/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return SavedTourDetail.parse(raw);
}

/**
 * Delete a saved tour (FR-P2.3). One that is already gone counts as deleted: the
 * answer to an earlier try can get lost.
 */
export async function deleteTour(
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  try {
    await request<void>(`/tours/${id}`, { method: "DELETE", signal });
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
}

/** Mint (or return the existing) read-only share link for a tour (FR-P3.1). */
export async function shareTour(
  id: string,
  signal?: AbortSignal,
): Promise<ShareResponse> {
  const raw = await request<unknown>(`/tours/${id}/share`, {
    method: "POST",
    signal,
  });
  return ShareResponse.parse(raw);
}

/** Revoke a tour's share link (FR-P3.4); the old URL immediately 404s. */
export async function unshareTour(
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  await request<void>(`/tours/${id}/share`, { method: "DELETE", signal });
}

/**
 * Public read of a shared tour by slug (FR-P3.2). No auth required — the route
 * is `@Public()`; an anonymous recipient can open it. Throws {@link ApiError}
 * 404 when the slug is unknown or has been revoked.
 */
export async function getSharedTour(slug: string): Promise<SharedTour> {
  const raw = await request<unknown>(`/shared/${slug}`);
  return SharedTour.parse(raw);
}

/** Same-origin URL of a tour's map snapshot (FR-W4). Use as an `<img src>`. */
export function tourPreviewUrl(id: string): string {
  return `${BASE}/tours/${id}/preview`;
}

/**
 * Upload the client-captured map snapshot for a tour (FR-W4). Sent as raw
 * image/webp — not JSON — so it bypasses `request()`; we still attach the
 * double-submit CSRF header for the mutating PUT and carry the session cookie.
 */
export async function saveTourPreview(id: string, image: Blob): Promise<void> {
  const headers = new Headers({ "Content-Type": "image/webp" });
  const token = readCookie(CSRF_COOKIE);
  if (token) headers.set(CSRF_HEADER, token);
  const res = await fetch(`${BASE}/tours/${id}/preview`, {
    method: "PUT",
    headers,
    body: image,
    credentials: "include",
  });
  if (!res.ok) {
    throw new ApiError(res.status, `/tours/${id}/preview`, await res.text());
  }
}

// ─── Admin: precompute dashboard ──────────────────────────────────────────

export async function fetchPrecomputeSummary() {
  const raw = await request<unknown>("/admin/precompute/summary");
  return PrecomputeSummary.parse(raw);
}

export async function fetchStaleCaches(
  kind: PrecomputeKind,
  opts: { limit?: number; offset?: number } = {},
) {
  const qs = new URLSearchParams({ kind });
  if (opts.limit !== undefined) qs.set("limit", String(opts.limit));
  if (opts.offset !== undefined) qs.set("offset", String(opts.offset));
  const raw = await request<unknown>(
    `/admin/precompute/stale?${qs.toString()}`,
  );
  return StaleCacheListResponse.parse(raw);
}

export async function retriggerStale(input: RetriggerStaleRequest) {
  const raw = await request<unknown>("/admin/precompute/retrigger-stale", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return RetriggerStaleResponse.parse(raw);
}

/**
 * FR-I17: enqueue the Adventure Lab `adventure_id` backfill — re-fetches every
 * AL stage missing its id from Lab2Gpx. Admin-only; returns the job id.
 */
export async function backfillAdventureLabIds(): Promise<{ jobId: string }> {
  return request<{ jobId: string }>("/admin/adventure-labs/backfill-ids", {
    method: "POST",
  });
}

/** FR-I20: walking-precompute health for Adventure Lab stages (the "check"). */
export async function fetchAdventureLabWalkingStatus(): Promise<AdventureLabWalkingStatus> {
  const raw = await request<unknown>("/admin/precompute/adventure-labs");
  return AdventureLabWalkingStatus.parse(raw);
}

/** FR-I20: backfill walking paths for AL stages that lack them. */
export async function backfillAdventureLabWalking(): Promise<RetriggerStaleResponse> {
  const raw = await request<unknown>(
    "/admin/precompute/adventure-labs/backfill",
    { method: "POST" },
  );
  return RetriggerStaleResponse.parse(raw);
}

export async function retriggerOne(input: RetriggerOneRequest) {
  return request<{ jobId: string }>("/admin/precompute/retrigger-one", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

// ─── Auth (M6-β) ───────────────────────────────────────────────────────────

/**
 * Self-service registration; the server establishes a session on success. The
 * optional `turnstileToken` is the Cloudflare Turnstile response (FR-P5); the
 * server requires it only when captcha is configured.
 */
export async function register(
  input: RegisterInput,
  turnstileToken?: string,
): Promise<AuthUser> {
  const raw = await request<unknown>("/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, turnstileToken }),
  });
  return AuthUser.parse(raw);
}

/** Password login; the server sets the `sid` + `csrf` cookies on success. */
export async function login(input: LoginInput): Promise<AuthUser> {
  const raw = await request<unknown>("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return AuthUser.parse(raw);
}

/**
 * Logout; clears the cookies and deletes the Valkey session server-side. A 401
 * means that the session was over already, which is as good.
 */
export async function logout(signal?: AbortSignal): Promise<void> {
  try {
    await request<void>("/auth/logout", { method: "POST", signal });
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 401)) throw err;
  }
}

/**
 * Set or change the signed-in user's password. `currentPassword` is required
 * only when the account already has one (an OAuth-only account can set its
 * first password without it). Authenticated + CSRF-protected like any mutation.
 */
export async function setPassword(input: SetPasswordInput): Promise<void> {
  await request<void>("/auth/password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/**
 * The current session's user, or `null` when unauthenticated. `/auth/me` answers
 * 401 for an anonymous caller — a normal "logged out" signal here, not an error,
 * so swallow it and let callers treat null as unauthenticated. `stored` when it
 * is the service worker's stored answer, which is only a hint.
 */
export async function fetchMe(): Promise<{
  user: AuthUser | null;
  stored: boolean;
}> {
  let stored = false;
  const user = await askMe("/auth/me", {}, (res) => {
    stored = res.headers.has(STORED_HEADER);
  });
  return { user, stored };
}

/**
 * As `fetchMe`, but always the server's own answer, or a rejection when it can't
 * be asked. With the trailing slash the request falls under the service worker's
 * network-only rule for `/api/*`.
 */
export function fetchLiveMe(signal?: AbortSignal): Promise<AuthUser | null> {
  return askMe("/auth/me/", { cache: "no-store", signal });
}

/** Whose session the server itself sees now; `null` when signed out. */
export async function fetchLiveUserId(
  signal?: AbortSignal,
): Promise<string | null> {
  return (await fetchLiveMe(signal))?.id ?? null;
}

async function askMe(
  path: string,
  init: RequestInit,
  onAnswer?: (res: Response) => void,
): Promise<AuthUser | null> {
  try {
    return AuthUser.parse(await request<unknown>(path, init, onAnswer));
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

/** Enqueue an Adventure Lab sync for an area (FR-I19); returns the job id to poll. */
export async function syncAdventureLabs(
  input: AdventureLabSyncRequest,
): Promise<AdventureLabSyncResponse> {
  const raw = await request<unknown>("/adventure-labs/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return AdventureLabSyncResponse.parse(raw);
}

/** Poll an Adventure Lab sync job's progress (FR-I19). */
export async function getAdventureLabSyncStatus(
  jobId: string,
): Promise<AdventureLabSyncStatus> {
  const raw = await request<unknown>(`/adventure-labs/sync/${jobId}`);
  return AdventureLabSyncStatus.parse(raw);
}

/** How much of a circle the user's recent Adventure Lab syncs cover (FR-I22). */
export async function fetchAdventureLabCoverage(
  center: [number, number],
  radiusM: number,
  signal?: AbortSignal,
): Promise<AdventureLabCoverage> {
  const qs = new URLSearchParams({
    lng: String(center[0]),
    lat: String(center[1]),
    radiusM: String(Math.round(radiusM)),
  });
  const raw = await request<unknown>(`/adventure-labs/coverage?${qs}`, {
    signal,
  });
  return AdventureLabCoverage.parse(raw);
}

/** Age of the user's cache data in a bbox, as H3 hexagons (FR-I22). */
export async function fetchFreshnessGrid(
  bbox: BoundingBox,
  res: number,
  signal?: AbortSignal,
): Promise<FreshnessGrid> {
  const qs = new URLSearchParams({
    west: String(bbox.minLng),
    south: String(bbox.minLat),
    east: String(bbox.maxLng),
    north: String(bbox.maxLat),
    res: String(res),
  });
  const raw = await request<unknown>(`/caches/freshness-grid?${qs}`, {
    signal,
  });
  return FreshnessGrid.parse(raw);
}

/** Caches a short walk reaches around each spot in the view, as H3 hexagons (FR-M17). */
export async function fetchDensityGrid(
  input: DensityGridInput,
  signal?: AbortSignal,
): Promise<DensityGrid> {
  const raw = await request<unknown>("/tours/density-grid", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  return DensityGrid.parse(raw);
}

/** The user's latest cache import, or null (FR-I22). */
export async function fetchLatestImport(): Promise<LatestImport | null> {
  const raw = await request<{ latest: LatestImport | null }>(
    "/gpx/latest-import",
  );
  return raw.latest;
}

/** The signed-in user's editable profile settings (FR-I19). */
export async function fetchProfile(): Promise<ProfileResponse> {
  const raw = await request<unknown>("/auth/profile");
  return ProfileResponse.parse(raw);
}

/** Update the signed-in user's profile (Geocaching account GUID). */
export async function updateProfile(
  input: UpdateProfileInput,
): Promise<ProfileResponse> {
  const raw = await request<unknown>("/auth/profile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return ProfileResponse.parse(raw);
}

/** The signed-in user's paired Garmin devices (FR-D1). */
export async function listDevices(): Promise<DeviceList> {
  return DeviceList.parse(await request<unknown>("/devices"));
}

/** Approve the code a device shows, naming the device (FR-D1). */
export async function approveDevice(input: ApproveDeviceInput): Promise<void> {
  await request<void>("/devices/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/** Revoke a paired device's token (FR-D1). */
export async function revokeDevice(id: string): Promise<void> {
  await request<void>(`/devices/${id}`, { method: "DELETE" });
}

/** This deployment's privacy facts — public, for the /privacy page (FR-P13). */
export async function fetchPrivacyPolicy(): Promise<PolicyFacts> {
  return PolicyFacts.parse(await request<unknown>("/privacy/policy"));
}

/** Privacy status for the signed-in user (FR-P13/FR-P14). */
export interface PrivacyStatus {
  policyVersion: string;
  seenVersion: string | null;
  consents: ConsentList;
}

export async function fetchPrivacyStatus(): Promise<PrivacyStatus> {
  const raw = await request<PrivacyStatus>("/privacy/status");
  return { ...raw, consents: ConsentList.parse(raw.consents) };
}

/** Record that the user has seen this policy version (dismisses the notice). */
export async function markPrivacySeen(version: string): Promise<void> {
  await request<void>("/privacy/seen", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version }),
  });
}

export async function grantConsent(
  purpose: ConsentPurpose,
): Promise<ConsentList> {
  return ConsentList.parse(
    await request<unknown>(`/privacy/consents/${purpose}`, { method: "POST" }),
  );
}

/** Withdraw a consent — the server deletes that purpose's data at once (FR-P14). */
export async function withdrawConsent(
  purpose: ConsentPurpose,
): Promise<ConsentList> {
  return ConsentList.parse(
    await request<unknown>(`/privacy/consents/${purpose}`, {
      method: "DELETE",
    }),
  );
}

/** URL of the "download my data" file (FR-P16); a plain link downloads it. */
export const PRIVACY_EXPORT_URL = `${BASE}/privacy/export`;

/** Delete the account and everything it owns (FR-P15). Signs out server-side. */
/**
 * Delete the signed-in account. `account` tells the service worker which one it
 * is (`noteDeletedAccount`), and only when the email is that account's own: the
 * server checks the email, so its 204 is then certainly about that account.
 */
export async function deleteAccount(
  input: DeleteAccountInput,
  account: AuthUser | null,
): Promise<void> {
  const plain = (email: string) => email.trim().toLowerCase();
  let status = 0;
  await request<void>(
    "/privacy/delete-account",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(account && plain(account.email) === plain(input.email)
          ? { [ACCOUNT_HEADER]: account.id }
          : {}),
      },
      body: JSON.stringify(input),
    },
    (res) => (status = res.status),
  );
  if (status !== 204) throw new Error(`Deletion not confirmed: ${status}`);
}

/** The server's answer to a deletion when the account was gone already. */
export const isAccountMissing = (err: unknown): boolean =>
  err instanceof ApiError &&
  err.status === 404 &&
  err.body.includes("Account not found");

// ── Imported walks (FR-A1–FR-A5, ADR-0044) ────────────────────────────────

/** Read a recorded walk (GPX): track, visited caches, matching tours. Stores nothing. */
export async function previewWalk(file: File): Promise<ActivityPreview> {
  const form = new FormData();
  form.append("file", file);
  const raw = await request<unknown>("/activities/preview", {
    method: "POST",
    body: form,
  });
  return ActivityPreview.parse(raw);
}

/**
 * Store a walk on `tourId`, or (without one) as a new ad hoc tour. 403 with
 * `walks_consent_required` until the walks consent is given.
 */
export async function importWalk(
  file: File,
  tourId: string | null,
  outcomes: { cacheId: number; outcome: VisitOutcome }[],
): Promise<CreatedActivity> {
  const form = new FormData();
  form.append("file", file);
  if (tourId) form.append("tourId", tourId);
  form.append("outcomes", JSON.stringify(outcomes));
  const raw = await request<unknown>("/activities", {
    method: "POST",
    body: form,
  });
  return CreatedActivity.parse(raw);
}

/** A saved tour's walks with their tracks, newest first. */
export async function listTourWalks(tourId: string): Promise<ActivityDetail[]> {
  const raw = await request<unknown>(`/tours/${tourId}/activities`);
  return z.array(ActivityDetail).parse(raw);
}

/** Each walked tour's latest outing, counted (found / not found / skipped). */
export async function fetchWalkOutings(): Promise<TourOuting[]> {
  const raw = await request<unknown>("/activities/outings");
  return z.array(TourOuting).parse(raw);
}

/** Set a walk's visit outcomes by hand; `auto` = follow finds and syncs again. */
export async function updateWalkOutcomes(
  id: string,
  outcomes: { cacheId: number; outcome: VisitOutcome | "auto" }[],
): Promise<ActivityDetail> {
  const raw = await request<unknown>(`/activities/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ outcomes }),
  });
  return ActivityDetail.parse(raw);
}

export async function deleteWalk(id: string): Promise<void> {
  await request<void>(`/activities/${id}`, { method: "DELETE" });
}

// ── Garmin Connect walk sync (FR-A6, ADR-0052) ────────────────────────────

/** Is Garmin connected, and how is the sync doing. `available:false` = off on this server. */
export async function fetchGarminConnection(): Promise<GarminConnection> {
  return GarminConnection.parse(await request<unknown>("/garmin/connection"));
}

/**
 * Hand the user's Garmin Personal API key to the sync service. 403 with
 * `walks_consent_required` until the walks consent is given; 422 when Garmin
 * refuses the key.
 */
export async function connectGarmin(
  input: GarminConnectInput,
): Promise<GarminConnection> {
  const raw = await request<unknown>("/garmin/connection", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return GarminConnection.parse(raw);
}

/** Forget the key; walks imported so far stay. */
export async function disconnectGarmin(): Promise<void> {
  await request<void>("/garmin/connection", { method: "DELETE" });
}

/** Fetch new walks from Garmin now instead of waiting for the next run. */
export async function syncGarminNow(): Promise<GarminSyncResult> {
  return GarminSyncResult.parse(
    await request<unknown>("/garmin/sync", { method: "POST" }),
  );
}

// ---- coverage map + region requests (FR-R1–R4, ADR-0054) ----------------------

/** Covered regions and the demand for others; public, cached for 5 minutes. */
export async function getCoverage(opts?: {
  /** Skip the browser's HTTP cache, e.g. right after a request was added. */
  fresh?: boolean;
}): Promise<Coverage> {
  return Coverage.parse(
    await request<unknown>(
      "/coverage",
      opts?.fresh ? { cache: "no-cache" } : undefined,
    ),
  );
}

/** Ask for a region; the withdraw token comes back once. */
export async function requestRegion(
  input: RegionRequestInput,
): Promise<RegionRequestCreated> {
  const raw = await request<unknown>("/region-requests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return RegionRequestCreated.parse(raw);
}

/** Withdraw a region request by its token. */
export async function withdrawRegionRequest(token: string): Promise<void> {
  await request<void>(`/region-requests/${encodeURIComponent(token)}`, {
    method: "DELETE",
  });
}

export async function fetchAdminRegionRequests(): Promise<AdminRegionRequests> {
  return AdminRegionRequests.parse(
    await request<unknown>("/admin/region-requests"),
  );
}

/** Same-origin URL of the ready-to-email CSV (admin session). */
export function regionRequestsReadyCsvUrl(): string {
  return `${BASE}/admin/region-requests/ready.csv`;
}

export async function markRegionRequestsNotified(
  input: MarkNotifiedInput,
): Promise<{ deleted: number }> {
  return request<{ deleted: number }>("/admin/region-requests/notified", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}
