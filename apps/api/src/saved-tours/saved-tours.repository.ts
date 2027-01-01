// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import type { Tours } from "@gctp/shared";
import type { Database } from "@gctp/db";
import { type Kysely, sql } from "kysely";
import { KYSELY } from "../database/database.tokens.js";
import { mintShareSlug } from "./share-slug.js";

/** Postgres unique-violation SQLSTATE — a share-slug collision retries. */
const UNIQUE_VIOLATION = "23505";

/**
 * The derived row a saved tour persists. The service builds this from the
 * client's PlanResult (typed columns are derived, never trusted from the
 * wire); the repository just maps it to SQL.
 */
export interface SaveTourRow {
  ownerId: string;
  name: string;
  startPoint: { lng: number; lat: number };
  parkingPoint: { lng: number; lat: number } | null;
  cacheIds: number[];
  totalMeters: number;
  totalSeconds: number;
  /** GeoJSON LineString geometry of the routed loop. */
  geom: unknown;
  scoreBreakdown: Record<string, number>;
  /** Full StoredPlan (PlanResult + cache snapshot). */
  plan: Tours.StoredPlan;
  /** 'adhoc' for a tour made from an imported walk (ADR-0044). */
  origin?: "planned" | "adhoc";
}

/** Lean row for the list endpoint. */
export interface TourSummaryRow {
  id: string;
  name: string;
  total_meters: string;
  total_seconds: string;
  cache_count: number;
  is_shared: boolean;
  has_preview: boolean;
  /** GeoJSON string from ST_AsGeoJSON(start_point) — the tour's start anchor,
   *  for client-side "distance from me" + nearest-first sort on the list. */
  start_geojson: string;
  origin: "planned" | "adhoc";
  walk_count: number;
  walked_days: number;
  last_walked_at: Date | null;
  /** `[{ id, status }]` for archived / missing / disabled caches (ADR-0056). */
  unavailable_caches: { id: string | number; status: string }[];
  found_count: number;
  still_to_find: number;
  created_at: Date;
  /** Bumped by a trigger on every change (rename, edit) — a course's version. */
  updated_at: Date;
}

/** Lean row for the planner-map footprints layer (Feature 1). */
export interface TourFootprintRow {
  id: string;
  name: string;
  /** GeoJSON LineString string from ST_AsGeoJSON(ST_Simplify(geom)). */
  geom_geojson: string;
  /** bigint[] — node-pg returns the elements as strings. */
  cache_ids: (string | number)[];
  walk_count: number;
  unavailable_caches: { id: string | number; status: string }[];
  found_count: number;
  still_to_find: number;
}

/** Full row for detail / just-saved responses. */
export interface TourDetailRow extends TourSummaryRow {
  /** bigint[] of the tour's found caches, tour order (ADR-0057). */
  found_cache_ids: (string | number)[];
  /** bigint[] of skipped (dropped) caches the owner no longer has (ADR-0056). */
  gone_dropped_ids: (string | number)[];
  parking_geojson: string | null;
  /** Parsed JSONB — validated by the service against StoredPlan. */
  plan: unknown;
}

/**
 * The tour's caches that can't be visited as planned (ADR-0056), checked
 * against the owner's caches by primary key: gone (`missing`), `archived`,
 * `probably-archived` (ADR-0058), or `disabled` (in that order of precedence).
 * Tour order; `[]` when all are fine.
 */
const UNAVAILABLE_CACHES = sql`
  (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'id', x.cid,
            'status', CASE WHEN c.id IS NULL THEN 'missing'
                           WHEN c.archived THEN 'archived'
                           WHEN c.probably_archived_at IS NOT NULL THEN 'probably-archived'
                           ELSE 'disabled' END) ORDER BY x.i), '[]'::jsonb)
     FROM unnest(tours.cache_ids) WITH ORDINALITY AS x(cid, i)
     LEFT JOIN caches c ON c.id = x.cid AND c.owner_id = tours.owner_id
     WHERE c.id IS NULL OR c.archived OR c.disabled
        OR c.probably_archived_at IS NOT NULL) AS unavailable_caches
`;

/**
 * Found status of the tour's caches under the owner's found-source choice
 * (ADR-0057, `effective_finds`): how many are found, and how many can still be
 * found (not found, row present, not (probably) archived — a disabled one
 * still counts).
 */
const FIND_COUNTS = sql`
  (SELECT count(*)::int FROM unnest(tours.cache_ids) AS x(cid)
     WHERE EXISTS (SELECT 1 FROM effective_finds f
                    WHERE f.cache_id = x.cid AND f.user_id = tours.owner_id)) AS found_count,
  (SELECT count(*)::int FROM unnest(tours.cache_ids) AS x(cid)
     JOIN caches c ON c.id = x.cid AND c.owner_id = tours.owner_id
     WHERE NOT c.archived AND c.probably_archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM effective_finds f
                        WHERE f.cache_id = x.cid AND f.user_id = tours.owner_id)) AS still_to_find
`;

const SUMMARY_COLUMNS = sql`
  id,
  name,
  total_meters,
  total_seconds,
  cardinality(cache_ids)::int AS cache_count,
  (share_slug IS NOT NULL) AS is_shared,
  (preview_image IS NOT NULL) AS has_preview,
  ST_AsGeoJSON(start_point) AS start_geojson,
  origin,
  (SELECT count(*)::int FROM activities a WHERE a.tour_id = tours.id) AS walk_count,
  (SELECT count(DISTINCT (a.started_at AT TIME ZONE 'UTC')::date)::int
     FROM activities a WHERE a.tour_id = tours.id) AS walked_days,
  (SELECT max(a.started_at) FROM activities a WHERE a.tour_id = tours.id) AS last_walked_at,
  ${UNAVAILABLE_CACHES},
  ${FIND_COUNTS},
  created_at,
  updated_at
`;

/** Summary columns + the geometry/plan a detail row carries. Reused by every
 *  SELECT/RETURNING that yields a {@link TourDetailRow}. */
const DETAIL_COLUMNS = sql`
  id, name, total_meters, total_seconds,
  cardinality(cache_ids)::int AS cache_count,
  (share_slug IS NOT NULL) AS is_shared,
  (preview_image IS NOT NULL) AS has_preview,
  created_at, updated_at,
  ST_AsGeoJSON(start_point) AS start_geojson,
  ST_AsGeoJSON(parking_point) AS parking_geojson,
  origin,
  (SELECT count(*)::int FROM activities a WHERE a.tour_id = tours.id) AS walk_count,
  (SELECT count(DISTINCT (a.started_at AT TIME ZONE 'UTC')::date)::int
     FROM activities a WHERE a.tour_id = tours.id) AS walked_days,
  (SELECT max(a.started_at) FROM activities a WHERE a.tour_id = tours.id) AS last_walked_at,
  ${UNAVAILABLE_CACHES},
  ${FIND_COUNTS},
  (SELECT COALESCE(array_agg(x.cid ORDER BY x.i), '{}')
     FROM unnest(tours.cache_ids) WITH ORDINALITY AS x(cid, i)
     WHERE EXISTS (SELECT 1 FROM effective_finds f
                    WHERE f.cache_id = x.cid AND f.user_id = tours.owner_id)) AS found_cache_ids,
  (SELECT COALESCE(array_agg(d.id::bigint), '{}')
     FROM jsonb_array_elements_text(COALESCE(plan->'droppedCacheIds', '[]')) AS d(id)
     WHERE NOT EXISTS (SELECT 1 FROM caches c
                        WHERE c.id = d.id::bigint AND c.owner_id = tours.owner_id)) AS gone_dropped_ids,
  plan
`;

/**
 * Persistence for saved tours (M6-γ). Every method is owner-scoped — a
 * cross-tenant id reads/writes nothing, so the service surfaces it as 404
 * (FR-P2.2, indistinguishable from "does not exist").
 */
@Injectable()
export class SavedToursRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<Database>) {}

  /**
   * `db` lets a caller save inside its own transaction (an imported walk and
   * the ad hoc tour it creates, ADR-0044).
   */
  async save(
    row: SaveTourRow,
    db: Kysely<Database> = this.db,
  ): Promise<TourDetailRow> {
    const start = sql`ST_SetSRID(ST_MakePoint(${row.startPoint.lng}, ${row.startPoint.lat}), 4326)::geography`;
    const parking = row.parkingPoint
      ? sql`ST_SetSRID(ST_MakePoint(${row.parkingPoint.lng}, ${row.parkingPoint.lat}), 4326)::geography`
      : sql`NULL`;
    const geom = sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(row.geom)}), 4326)::geography`;

    const inserted = await sql<TourDetailRow>`
      INSERT INTO tours (
        owner_id, name, start_point, parking_point, cache_ids,
        total_meters, total_seconds, geom, score_breakdown, plan, origin
      ) VALUES (
        ${row.ownerId},
        ${row.name},
        ${start},
        ${parking},
        ${sql.val(row.cacheIds)}::bigint[],
        ${row.totalMeters},
        ${row.totalSeconds},
        ${geom},
        ${JSON.stringify(row.scoreBreakdown)}::jsonb,
        ${JSON.stringify(row.plan)}::jsonb,
        ${row.origin ?? "planned"}
      )
      RETURNING ${DETAIL_COLUMNS}
    `.execute(db);

    return inserted.rows[0]!;
  }

  /**
   * Overwrite an existing tour in place (FR-P2.4) — re-planned/edited route.
   * Replaces the typed columns + `plan`, and leaves `created_at` and
   * `share_slug`: the tour's share link stays live. The stored preview shows the
   * route it was made of, so it goes with it; the client sends a new one.
   * Owner-scoped — returns null cross-tenant (→ service 404).
   */
  async update(
    ownerId: string,
    id: string,
    row: Omit<SaveTourRow, "ownerId">,
    db: Kysely<Database> = this.db,
  ): Promise<TourDetailRow | null> {
    const start = sql`ST_SetSRID(ST_MakePoint(${row.startPoint.lng}, ${row.startPoint.lat}), 4326)::geography`;
    const parking = row.parkingPoint
      ? sql`ST_SetSRID(ST_MakePoint(${row.parkingPoint.lng}, ${row.parkingPoint.lat}), 4326)::geography`
      : sql`NULL`;
    const geom = sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(row.geom)}), 4326)::geography`;

    const updated = await sql<TourDetailRow>`
      UPDATE tours SET
        name = ${row.name},
        start_point = ${start},
        parking_point = ${parking},
        cache_ids = ${sql.val(row.cacheIds)}::bigint[],
        total_meters = ${row.totalMeters},
        total_seconds = ${row.totalSeconds},
        geom = ${geom},
        score_breakdown = ${JSON.stringify(row.scoreBreakdown)}::jsonb,
        plan = ${JSON.stringify(row.plan)}::jsonb,
        preview_image = NULL,
        preview_mime = NULL
      WHERE owner_id = ${ownerId} AND id = ${id}
      RETURNING ${DETAIL_COLUMNS}
    `.execute(db);

    return updated.rows[0] ?? null;
  }

  /**
   * Mint (or return the existing) opaque share slug for a tour (FR-P3.1).
   * Idempotent via COALESCE — an already-shared tour keeps its slug. Retries on
   * the rare slug collision with another tour. Null cross-tenant (→ 404).
   */
  async share(ownerId: string, id: string): Promise<string | null> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = mintShareSlug();
      try {
        const result = await sql<{ share_slug: string | null }>`
          UPDATE tours
          SET share_slug = COALESCE(share_slug, ${candidate})
          WHERE owner_id = ${ownerId} AND id = ${id}
          RETURNING share_slug
        `.execute(this.db);
        const updated = result.rows[0];
        if (!updated) return null; // cross-tenant / missing
        return updated.share_slug; // existing slug, or the one just minted
      } catch (err) {
        // Collided with another tour's slug — only possible when this row's
        // share_slug was NULL (COALESCE kept an existing one unchanged). Retry.
        if ((err as { code?: string }).code === UNIQUE_VIOLATION) continue;
        throw err;
      }
    }
    throw new Error(
      "Could not mint a unique share slug after several attempts",
    );
  }

  /** Revoke a tour's share (FR-P3.4) — nulls the slug. False cross-tenant. */
  async unshare(ownerId: string, id: string): Promise<boolean> {
    const result = await this.db
      .updateTable("tours")
      .set({ share_slug: null })
      .where("owner_id", "=", ownerId)
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirst();
    return !!result;
  }

  /**
   * Public slug lookup (FR-P3.2) — **NOT owner-scoped** by design: this backs
   * the anonymous `GET /shared/:slug` read. Returns only the tour name + stored
   * `plan` snapshot; the service projects the safe public subset (ADR-0022).
   */
  async findBySlug(
    slug: string,
  ): Promise<{ name: string; plan: unknown } | null> {
    const row = await this.db
      .selectFrom("tours")
      .select(["name", "plan"])
      .where("share_slug", "=", slug)
      .executeTakeFirst();
    return row ?? null;
  }

  async list(ownerId: string): Promise<TourSummaryRow[]> {
    const result = await sql<TourSummaryRow>`
      SELECT ${SUMMARY_COLUMNS}
      FROM tours
      WHERE owner_id = ${ownerId}
      ORDER BY created_at DESC
    `.execute(this.db);
    return result.rows;
  }

  /**
   * Distinct union of `cache_ids` across all the owner's saved tours — the
   * discovery anti-join set (Feature 2, ADR-0038). Empty when the user has no
   * saved tours. Owner-scoped (per-user GPX isolation).
   */
  async savedCacheIds(ownerId: string): Promise<number[]> {
    const result = await sql<{ id: string }>`
      SELECT DISTINCT unnest(cache_ids) AS id
      FROM tours
      WHERE owner_id = ${ownerId}
    `.execute(this.db);
    return result.rows.map((r) => Number(r.id));
  }

  /**
   * Lean footprints for the planner-map background layer (Feature 1): id, name,
   * a simplified GeoJSON LineString of each saved tour's routed loop, its
   * cache ids and its walk count (the map's walked filter). `geom`
   * is GEOGRAPHY → cast to geometry for `ST_Simplify` (~5 m tolerance in
   * degrees). Owner-scoped. Kept off the My Tours summary so that hot list stays
   * geometry-free.
   */
  async footprints(ownerId: string): Promise<TourFootprintRow[]> {
    const result = await sql<TourFootprintRow>`
      SELECT
        id,
        name,
        ST_AsGeoJSON(ST_Simplify(geom::geometry, 0.00005)) AS geom_geojson,
        cache_ids,
        (SELECT count(*)::int FROM activities a WHERE a.tour_id = tours.id) AS walk_count,
        ${UNAVAILABLE_CACHES},
        ${FIND_COUNTS}
      FROM tours
      WHERE owner_id = ${ownerId}
      ORDER BY created_at DESC
    `.execute(this.db);
    return result.rows;
  }

  async findById(ownerId: string, id: string): Promise<TourDetailRow | null> {
    const result = await sql<TourDetailRow>`
      SELECT ${DETAIL_COLUMNS}
      FROM tours
      WHERE owner_id = ${ownerId} AND id = ${id}
    `.execute(this.db);
    return result.rows[0] ?? null;
  }

  /** Rename in place; returns the updated detail row, or null cross-tenant. */
  async rename(
    ownerId: string,
    id: string,
    name: string,
  ): Promise<TourDetailRow | null> {
    const result = await sql<TourDetailRow>`
      UPDATE tours
      SET name = ${name}
      WHERE owner_id = ${ownerId} AND id = ${id}
      RETURNING ${DETAIL_COLUMNS}
    `.execute(this.db);
    return result.rows[0] ?? null;
  }

  /**
   * Store (or replace) the map snapshot for a tour. Owner-scoped — returns true
   * only when the caller's own row was updated, so a cross-tenant id is a no-op
   * the service surfaces as 404.
   */
  async savePreview(
    ownerId: string,
    id: string,
    image: Buffer,
    mime: string,
  ): Promise<boolean> {
    const result = await this.db
      .updateTable("tours")
      .set({ preview_image: image, preview_mime: mime })
      .where("owner_id", "=", ownerId)
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirst();
    return !!result;
  }

  /** Read a tour's stored snapshot; null cross-tenant or when none captured. */
  async getPreview(
    ownerId: string,
    id: string,
  ): Promise<{ image: Buffer; mime: string } | null> {
    const row = await this.db
      .selectFrom("tours")
      .select(["preview_image", "preview_mime"])
      .where("owner_id", "=", ownerId)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!row?.preview_image) return null;
    return {
      image: row.preview_image,
      mime: row.preview_mime ?? "application/octet-stream",
    };
  }

  /** Delete (its imported walks cascade); true when a row was removed. */
  /**
   * Delete a tour; its walks go with it (cascade). Walks synced from elsewhere
   * are remembered as dismissed in the same statement — the CTE reads them
   * before the cascade — so the sync never imports them again (FR-A6).
   */
  async delete(ownerId: string, id: string): Promise<boolean> {
    const res = await sql<{ id: string }>`
      WITH synced AS (
        SELECT owner_id, source, external_id FROM activities
        WHERE owner_id = ${ownerId} AND tour_id = ${id}
          AND external_id IS NOT NULL
      ), gone AS (
        DELETE FROM tours WHERE owner_id = ${ownerId} AND id = ${id}
        RETURNING id
      ), dismissed AS (
        INSERT INTO dismissed_walks (owner_id, source, external_id)
        SELECT owner_id, source, external_id FROM synced
        WHERE EXISTS (SELECT 1 FROM gone)
        ON CONFLICT DO NOTHING
      )
      SELECT id FROM gone
    `.execute(this.db);
    return res.rows.length > 0;
  }
}
