// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Caches, Geo, Tours } from "@gctp/shared";
import { CachesRepository } from "../caches/caches.repository.js";
import {
  type SaveTourRow,
  SavedToursRepository,
  type TourDetailRow,
  type TourSummaryRow,
} from "./saved-tours.repository.js";

/**
 * Save / list / open / rename / delete persisted tours (M6-γ, FR-P1/FR-P2).
 *
 * The typed columns are derived here from the client's PlanResult — never
 * trusted from a separate wire field — and the public cache snapshot is baked
 * at save time from the owner's own caches, so the saved `plan` is wholly
 * server-vouched. Cross-tenant reads surface as 404 (FR-P2.2).
 */
@Injectable()
export class SavedToursService {
  constructor(
    private readonly repo: SavedToursRepository,
    private readonly caches: CachesRepository,
  ) {}

  async save(
    ownerId: string,
    input: Tours.SaveTourInput,
  ): Promise<Tours.SavedTourDetail> {
    const fields = await this.derivePersistFields(ownerId, input);
    const row = await this.repo.save({ ownerId, ...fields });
    return this.toDetail(row);
  }

  /**
   * Overwrite an existing tour in place with a re-planned / edited route
   * (FR-P2.4). Re-derives the snapshot + typed columns exactly like {@link save}
   * (the route is wholly server-vouched); the repo preserves `created_at` and
   * the share slug, and drops the preview of the old route. 404 cross-tenant.
   */
  async update(
    ownerId: string,
    id: string,
    input: Tours.UpdateTourInput,
  ): Promise<Tours.SavedTourDetail> {
    const fields = await this.derivePersistFields(ownerId, input);
    const row = await this.repo.update(ownerId, id, fields);
    if (!row) throw new NotFoundException("Tour not found");
    return this.toDetail(row);
  }

  /**
   * Derive the persisted columns from the client's PlanResult: bake a
   * point-in-time cache snapshot from the owner's own caches (so the saved tour
   * and the public shared view render without re-reading owner-scoped tables
   * later — ADR-0022; ids that no longer resolve are simply absent, FR-P1.3),
   * and compute the typed columns server-side. Shared by save + update so the
   * two never drift.
   */
  private async derivePersistFields(
    ownerId: string,
    input: Tours.SaveTourInput,
  ): Promise<Omit<SaveTourRow, "ownerId">> {
    const { plan } = input;
    const dtos = await this.caches.findByIds(ownerId, plan.orderedCacheIds);
    const caches: Tours.StoredPlan["caches"] = dtos.map((c) => ({
      id: c.id,
      code: c.code,
      type: c.type,
      name: c.name,
      location: c.location,
    }));
    const storedPlan: Tours.StoredPlan = { ...plan, caches };

    // start_point is the loop anchor (parking.point is always present, even on
    // a centroid fallback); parking_point is the *chosen* parking, NULL when
    // the planner fell back to the centroid.
    const [startLng, startLat] = plan.parking.point.coordinates;
    return {
      name: input.name,
      startPoint: { lng: startLng, lat: startLat },
      parkingPoint: plan.parking.fallback
        ? null
        : { lng: startLng, lat: startLat },
      cacheIds: plan.orderedCacheIds,
      totalMeters: plan.totals.meters,
      totalSeconds: plan.totals.seconds,
      geom: plan.polyline,
      scoreBreakdown: plan.scoreBreakdown,
      plan: storedPlan,
    };
  }

  /**
   * Mint (idempotent) a public share link for a tour (FR-P3.1). Returns the
   * opaque slug + the client-relative path. 404 cross-tenant; 409 with a
   * `ShareRefusal` code for a tour that can't be shared, also when it already
   * has a link: that link answers 404.
   */
  async share(ownerId: string, id: string): Promise<Tours.ShareResponse> {
    const tour = await this.repo.findById(ownerId, id);
    if (!tour) throw new NotFoundException("Tour not found");
    const code = shareRefusal(Tours.StoredPlan.parse(tour.plan));
    if (code)
      throw new ConflictException({ code, message: "Tour can't be shared" });
    const slug = await this.repo.share(ownerId, id);
    if (!slug) throw new NotFoundException("Tour not found");
    return { slug, path: `/shared/${slug}` };
  }

  /** Revoke a tour's share (FR-P3.4). 404 cross-tenant. */
  async unshare(ownerId: string, id: string): Promise<void> {
    const ok = await this.repo.unshare(ownerId, id);
    if (!ok) throw new NotFoundException("Tour not found");
  }

  /**
   * Public read of a shared tour by slug (FR-P3.2, ADR-0022). Assembles the
   * safe public subset from the stored snapshot only — name, totals, geometry,
   * parking point, cache list — and drops everything else (score breakdown,
   * owner identity, dropped caches, per-leg detail). 404 when the slug is
   * unknown or has been revoked, and for as long as the tour can't be shared:
   * checked here because a tour can change after it was shared.
   */
  async getSharedBySlug(slug: string): Promise<Tours.SharedTour> {
    const row = await this.repo.findBySlug(slug);
    if (!row) throw new NotFoundException("Shared tour not found");
    const plan = Tours.StoredPlan.parse(row.plan);
    if (shareRefusal(plan))
      throw new NotFoundException("Shared tour not found");
    const offPath = Tours.polylineOffPath(plan.legs, plan.polyline);
    return {
      name: row.name,
      totals: plan.totals,
      polyline: plan.polyline,
      ...(offPath ? { offPath } : {}),
      parking: plan.parking.fallback ? null : plan.parking.point,
      caches: plan.caches,
    };
  }

  async list(ownerId: string): Promise<Tours.SavedTourSummary[]> {
    const rows = await this.repo.list(ownerId);
    return rows.map((r) => this.toSummary(r));
  }

  /**
   * Lean footprints for the planner-map background layer (Feature 1). Parses the
   * simplified GeoJSON LineString of each saved tour's loop. Owner-scoped.
   */
  async footprints(ownerId: string): Promise<Tours.SavedTourFootprint[]> {
    const rows = await this.repo.footprints(ownerId);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      geometry: Geo.GeoJsonLineString.parse(JSON.parse(r.geom_geojson)),
      cacheIds: r.cache_ids.map(Number),
      walkCount: r.walk_count,
      unavailableCaches: unavailable(r.unavailable_caches),
      foundCount: r.found_count,
      stillToFind: r.still_to_find,
    }));
  }

  async getById(ownerId: string, id: string): Promise<Tours.SavedTourDetail> {
    const row = await this.repo.findById(ownerId, id);
    if (!row) throw new NotFoundException("Tour not found");
    return this.toDetail(row);
  }

  async rename(
    ownerId: string,
    id: string,
    name: string,
  ): Promise<Tours.SavedTourDetail> {
    const row = await this.repo.rename(ownerId, id, name);
    if (!row) throw new NotFoundException("Tour not found");
    return this.toDetail(row);
  }

  async delete(ownerId: string, id: string): Promise<void> {
    const ok = await this.repo.delete(ownerId, id);
    if (!ok) throw new NotFoundException("Tour not found");
  }

  /**
   * Store the client-captured map snapshot (FR-W4). Owner-scoped; a cross-tenant
   * id surfaces as 404 like every other route here.
   */
  async savePreview(
    ownerId: string,
    id: string,
    image: Buffer,
    mime: string,
  ): Promise<void> {
    const ok = await this.repo.savePreview(ownerId, id, image, mime);
    if (!ok) throw new NotFoundException("Tour not found");
  }

  /** Read a tour's stored snapshot; 404 when missing or not the caller's. */
  async getPreview(
    ownerId: string,
    id: string,
  ): Promise<{ image: Buffer; mime: string }> {
    const preview = await this.repo.getPreview(ownerId, id);
    if (!preview) throw new NotFoundException("Tour preview not found");
    return preview;
  }

  private toSummary(r: TourSummaryRow): Tours.SavedTourSummary {
    return {
      id: r.id,
      name: r.name,
      totalMeters: Number(r.total_meters),
      totalSeconds: Number(r.total_seconds),
      cacheCount: r.cache_count,
      isShared: r.is_shared,
      hasPreview: r.has_preview,
      startPoint: JSON.parse(
        r.start_geojson,
      ) as Tours.SavedTourSummary["startPoint"],
      origin: r.origin,
      walkCount: r.walk_count,
      walkedDays: r.walked_days,
      lastWalkedAt: r.last_walked_at?.toISOString() ?? null,
      unavailableCaches: unavailable(r.unavailable_caches),
      foundCount: r.found_count,
      stillToFind: r.still_to_find,
      createdAt: r.created_at.toISOString(),
    };
  }

  private toDetail(r: TourDetailRow): Tours.SavedTourDetail {
    return {
      ...this.toSummary(r),
      foundCacheIds: (r.found_cache_ids ?? []).map(Number),
      parkingPoint: r.parking_geojson
        ? (JSON.parse(
            r.parking_geojson,
          ) as Tours.SavedTourDetail["parkingPoint"])
        : null,
      // Re-validate the stored JSONB on read — the column is untyped at the DB
      // layer, and this guards against a schema drift surfacing bad data.
      plan: withoutGoneDrops(
        Tours.StoredPlan.parse(r.plan),
        new Set((r.gone_dropped_ids ?? []).map(Number)),
      ),
    };
  }
}

/** Why this tour can't be shared (ADR-0022 point 8); null when it can. */
function shareRefusal(plan: Tours.StoredPlan): Tours.ShareRefusal | null {
  if (plan.caches.some((c) => Caches.locationIsPartOfGame(c.type)))
    return "hidden_cache_type";
  const stored = new Set(plan.caches.map((c) => c.id));
  return plan.orderedCacheIds.every((id) => stored.has(id))
    ? null
    : "missing_cache";
}

/**
 * A skipped cache the owner no longer has (deleted before its tour could be
 * repointed, ADR-0056) is left out of the plan as read: Replan sends the
 * plan's skipped caches back to the planner, which rejects an unknown id.
 */
function withoutGoneDrops(
  plan: Tours.StoredPlan,
  gone: ReadonlySet<number>,
): Tours.StoredPlan {
  if (gone.size === 0) return plan;
  return {
    ...plan,
    droppedCacheIds: plan.droppedCacheIds.filter((id) => !gone.has(id)),
    droppedCaches: plan.droppedCaches.filter((d) => !gone.has(d.id)),
  };
}

/** bigint ids arrive as strings or numbers; the status is the SQL CASE's. */
function unavailable(
  rows: { id: string | number; status: string }[] | null,
): Tours.UnavailableTourCache[] {
  return (rows ?? []).map((u) => ({
    id: Number(u.id),
    status: Tours.TourCacheStatus.parse(u.status),
  }));
}
