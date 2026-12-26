// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import type { Activities } from "@gctp/shared";
import type { Database } from "@gctp/db";
import { type Kysely, sql, type Transaction } from "kysely";
import { KYSELY } from "../database/database.tokens.js";

/** A cache of the user's near a walk. */
export interface NearCacheRow {
  id: string | number;
  code: string;
  name: string;
  type: string;
  lng: number;
  lat: number;
  /** When the user's find was recorded; null when not found. */
  found_at: Date | null;
  /** When the cache's data was last refreshed (export or import time). */
  data_at: Date | null;
}

/** Find + freshness of a cache now, to resolve walk outcomes. */
export interface CacheStateRow {
  id: string | number;
  found_at: Date | null;
  data_at: Date | null;
}

export interface TourMatchRow {
  id: string;
  name: string;
  created_at: Date;
  origin: "planned" | "adhoc";
  cache_ids: (string | number)[];
  overlap: number;
}

export interface ActivityRow {
  id: string;
  tour_id: string;
  name: string | null;
  source: Activities.ActivitySource;
  sport: Activities.ActivitySport;
  started_at: Date;
  ended_at: Date;
  stats: unknown;
  points?: unknown;
}

export interface InsertActivityRow {
  ownerId: string;
  tourId: string;
  name: string | null;
  source: Activities.ActivitySource;
  startedAt: Date;
  endedAt: Date;
  points: Activities.ActivityPoints;
  /** GeoJSON LineString of the track. */
  geom: unknown;
  stats: Activities.StoredActivityStats;
  /** Garmin's activity id for walks synced from Garmin (ADR-0052). */
  externalId?: string | null;
  /** The recording carries heart rate (ADR-0052). */
  hasHeartRate?: boolean;
  /** Walked (default) or cycled. */
  sport?: Activities.ActivitySport;
}

/** A stored walk recorded at the same time as another one (ADR-0052). */
export interface OverlappingWalkRow {
  id: string;
  tour_id: string;
  source: Activities.ActivitySource;
  external_id: string | null;
  name: string | null;
  started_at: Date;
  ended_at: Date;
  has_heart_rate: boolean;
}

const lineOf = (geojson: unknown) =>
  sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(geojson)}), 4326)`;

const SUMMARY = [
  "id",
  "tour_id",
  "name",
  "source",
  "sport",
  "started_at",
  "ended_at",
  "stats",
] as const;

/**
 * Imported walks (ADR-0044). Every method is owner-scoped: another user's id
 * reads and writes nothing (→ 404 in the service).
 */
@Injectable()
export class ActivitiesRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<Database>) {}

  /**
   * The user's caches within `radiusM` of the track (per-user isolation: only
   * `owner_id = user` rows). The track is a LineString, so a cache passed
   * between two thinned points still counts; the visit timing is computed from
   * the points afterwards. Backed by the GIST index on `caches.location`.
   */
  async cachesNear(
    ownerId: string,
    line: unknown,
    radiusM: number,
  ): Promise<NearCacheRow[]> {
    const res = await sql<NearCacheRow>`
      SELECT c.id, c.code, c.name, c.type,
        ST_X(c.location::geometry) AS lng,
        ST_Y(c.location::geometry) AS lat,
        f.found_at,
        COALESCE(c.source_exported_at, c.last_seen_at) AS data_at
      FROM caches c
      LEFT JOIN effective_finds f ON f.cache_id = c.id AND f.user_id = ${ownerId}
      WHERE c.owner_id = ${ownerId}
        AND ST_DWithin(c.location, ${lineOf(line)}::geography, ${radiusM})
    `.execute(this.db);
    return res.rows;
  }

  /**
   * The user's find and the data date (as the data-age map counts it, FR-I22)
   * of the given caches now — a walk's outcomes follow them (ADR-0044).
   */
  async cacheStates(
    ownerId: string,
    ids: readonly number[],
  ): Promise<CacheStateRow[]> {
    if (ids.length === 0) return [];
    const res = await sql<CacheStateRow>`
      SELECT c.id, f.found_at,
        COALESCE(c.source_exported_at, c.last_seen_at) AS data_at
      FROM caches c
      LEFT JOIN effective_finds f ON f.cache_id = c.id AND f.user_id = ${ownerId}
      WHERE c.owner_id = ${ownerId} AND c.id = ANY(${sql.val(ids)}::bigint[])
    `.execute(this.db);
    return res.rows;
  }

  /** The caches on each of the given tours' plans (FR-A3: what a walk counts). */
  async tourCacheIds(
    ownerId: string,
    tourIds: readonly string[],
  ): Promise<Map<string, Set<number>>> {
    if (tourIds.length === 0) return new Map();
    const rows = await this.db
      .selectFrom("tours")
      .select(["id", "cache_ids"])
      .where("owner_id", "=", ownerId)
      .where("id", "in", [...tourIds])
      .execute();
    return new Map(rows.map((r) => [r.id, new Set(r.cache_ids.map(Number))]));
  }

  /**
   * The owner's walks covering at least half of the shorter of it and
   * [startedAt, endedAt]: recordings of the same outing (another device, or a
   * GPX of it uploaded before). Uses activities_owner_started_idx.
   */
  async overlappingWalks(
    ownerId: string,
    startedAt: string,
    endedAt: string,
  ): Promise<OverlappingWalkRow[]> {
    return this.db
      .selectFrom("activities")
      .select([
        "id",
        "tour_id",
        "source",
        "external_id",
        "name",
        "started_at",
        "ended_at",
        "has_heart_rate",
      ])
      .where("owner_id", "=", ownerId)
      .where("started_at", "<", new Date(endedAt))
      .where("ended_at", ">", new Date(startedAt))
      .where(
        sql<boolean>`EXTRACT(EPOCH FROM LEAST(ended_at, ${endedAt}::timestamptz) - GREATEST(started_at, ${startedAt}::timestamptz))
          >= 0.5 * LEAST(EXTRACT(EPOCH FROM ended_at - started_at), EXTRACT(EPOCH FROM ${endedAt}::timestamptz - ${startedAt}::timestamptz))`,
      )
      .orderBy("started_at")
      .execute();
  }

  /** Is `tourId` one of the owner's ad hoc tours (made from walks)? */
  async isAdhoc(ownerId: string, tourId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom("tours")
      .select("origin")
      .where("owner_id", "=", ownerId)
      .where("id", "=", tourId)
      .executeTakeFirst();
    return row?.origin === "adhoc";
  }

  /**
   * The owner's ad hoc tour with a walk that started on the same UTC day as
   * `startedAt`, whose route comes within `radiusM` of a sampled point: the
   * recording was stopped and started again (owner, 2026-12-14). Ad hoc tours
   * are one outing each, so another day never joins them. The tour touched by
   * the most sampled points wins. Uses activities_owner_started_idx.
   */
  async sameDayAdhocTour(
    ownerId: string,
    startedAt: string,
    sample: readonly [number, number][],
    radiusM: number,
  ): Promise<string | null> {
    if (sample.length === 0) return null;
    const day = startedAt.slice(0, 10);
    const res = await sql<{ id: string }>`
      WITH pts AS (
        SELECT ST_SetSRID(ST_MakePoint(x, y), 4326)::geography AS g
        FROM unnest(${sql.val(sample.map((p) => p[0]))}::float8[],
                    ${sql.val(sample.map((p) => p[1]))}::float8[]) AS u(x, y)
      ),
      near AS (
        SELECT t.id,
          (SELECT count(*) FROM pts WHERE ST_DWithin(pts.g, t.geom, ${radiusM})) AS n
        FROM tours t
        WHERE t.owner_id = ${ownerId} AND t.origin = 'adhoc'
          AND EXISTS (
            SELECT 1 FROM activities a
            WHERE a.tour_id = t.id AND a.owner_id = ${ownerId}
              AND a.started_at >= (${day}::date)::timestamp AT TIME ZONE 'UTC'
              AND a.started_at < (${day}::date + 1)::timestamp AT TIME ZONE 'UTC'
          )
      )
      SELECT id FROM near WHERE n > 0 ORDER BY n DESC LIMIT 1
    `.execute(this.db);
    return res.rows[0]?.id ?? null;
  }

  /** Delete the owner's walks by id, inside a caller's transaction. */
  async deleteMany(
    ownerId: string,
    ids: readonly string[],
    db: Kysely<Database> = this.db,
  ): Promise<void> {
    if (ids.length === 0) return;
    await db
      .deleteFrom("activities")
      .where("owner_id", "=", ownerId)
      .where("id", "in", [...ids])
      .execute();
  }

  /**
   * The user's saved tours a walk may belong to (FR-A2): the share of `sample`
   * points within `radiusM` of each tour's route, best first, tours with no
   * point near left out. `tourIds` limits it to those tours.
   */
  async matchTours(
    ownerId: string,
    sample: readonly [number, number][],
    radiusM: number,
    limit: number,
    opts: { plannedOnly?: boolean; tourIds?: readonly string[] } = {},
  ): Promise<TourMatchRow[]> {
    if (sample.length === 0) return [];
    const onlyIds = opts.tourIds
      ? sql`AND t.id = ANY(${sql.val(opts.tourIds)}::uuid[])`
      : sql``;
    const lngs = sample.map((p) => p[0]);
    const lats = sample.map((p) => p[1]);
    const res = await sql<TourMatchRow>`
      WITH pts AS (
        SELECT ST_SetSRID(ST_MakePoint(x, y), 4326)::geography AS g
        FROM unnest(${sql.val(lngs)}::float8[], ${sql.val(lats)}::float8[]) AS u(x, y)
      )
      SELECT * FROM (
        SELECT t.id, t.name, t.created_at, t.origin, t.cache_ids,
          (SELECT count(*) FROM pts WHERE ST_DWithin(pts.g, t.geom, ${radiusM}))::float8
            / ${sample.length} AS overlap
        FROM tours t
        WHERE t.owner_id = ${ownerId}
          AND (${!opts.plannedOnly} OR t.origin <> 'adhoc')
          ${onlyIds}
      ) m
      WHERE m.overlap > 0
      ORDER BY m.overlap DESC, m.created_at DESC
      LIMIT ${limit}
    `.execute(this.db);
    return res.rows;
  }

  /** Run `fn` in one transaction (the walk and the ad hoc tour it creates). */
  transaction<T>(fn: (trx: Transaction<Database>) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(fn);
  }

  async insert(
    row: InsertActivityRow,
    db: Kysely<Database> = this.db,
  ): Promise<ActivityRow> {
    const res = await sql<ActivityRow>`
      INSERT INTO activities (
        owner_id, tour_id, name, source, external_id, has_heart_rate, sport,
        started_at, ended_at, points, geom, stats
      ) VALUES (
        ${row.ownerId}, ${row.tourId}, ${row.name}, ${row.source},
        ${row.externalId ?? null}, ${row.hasHeartRate ?? false},
        ${row.sport ?? "walking"},
        ${row.startedAt}, ${row.endedAt},
        ${JSON.stringify(row.points)}::jsonb,
        ${lineOf(row.geom)}::geography,
        ${JSON.stringify(row.stats)}::jsonb
      )
      RETURNING id, tour_id, name, source, sport, started_at, ended_at, stats, points
    `.execute(db);
    return res.rows[0]!;
  }

  /** All the owner's walks without their tracks, newest first. */
  async listSummaries(ownerId: string): Promise<ActivityRow[]> {
    return this.db
      .selectFrom("activities")
      .select([...SUMMARY])
      .where("owner_id", "=", ownerId)
      .orderBy("started_at", "desc")
      .execute();
  }

  /** A tour's walks with their tracks, newest first. */
  async listForTour(ownerId: string, tourId: string): Promise<ActivityRow[]> {
    return this.db
      .selectFrom("activities")
      .select([...SUMMARY, "points"])
      .where("owner_id", "=", ownerId)
      .where("tour_id", "=", tourId)
      .orderBy("started_at", "desc")
      .execute();
  }

  async findById(ownerId: string, id: string): Promise<ActivityRow | null> {
    const row = await this.db
      .selectFrom("activities")
      .select([...SUMMARY, "points"])
      .where("owner_id", "=", ownerId)
      .where("id", "=", id)
      .executeTakeFirst();
    return row ?? null;
  }

  async update(
    ownerId: string,
    id: string,
    set: { tourId?: string; stats?: Activities.StoredActivityStats },
  ): Promise<ActivityRow | null> {
    const row = await this.db
      .updateTable("activities")
      .set({
        ...(set.tourId ? { tour_id: set.tourId } : {}),
        ...(set.stats ? { stats: JSON.stringify(set.stats) } : {}),
      })
      .where("owner_id", "=", ownerId)
      .where("id", "=", id)
      .returning([...SUMMARY, "points"])
      .executeTakeFirst();
    return row ?? null;
  }

  /**
   * Delete a walk; one synced from elsewhere is remembered as dismissed in
   * the same statement, so the sync never imports it again (FR-A6).
   */
  async delete(ownerId: string, id: string): Promise<boolean> {
    const res = await sql<{ id: string }>`
      WITH gone AS (
        DELETE FROM activities WHERE owner_id = ${ownerId} AND id = ${id}
        RETURNING id, owner_id, source, external_id
      ), dismissed AS (
        INSERT INTO dismissed_walks (owner_id, source, external_id)
        SELECT owner_id, source, external_id FROM gone
        WHERE external_id IS NOT NULL
        ON CONFLICT DO NOTHING
      )
      SELECT id FROM gone
    `.execute(this.db);
    return res.rows.length > 0;
  }

  /** Did the user delete this synced walk before (FR-A6)? Primary-key lookup. */
  async isDismissed(
    ownerId: string,
    source: Activities.ActivitySource,
    externalId: string,
  ): Promise<boolean> {
    const row = await this.db
      .selectFrom("dismissed_walks")
      .select("external_id")
      .where("owner_id", "=", ownerId)
      .where("source", "=", source)
      .where("external_id", "=", externalId)
      .executeTakeFirst();
    return row !== undefined;
  }

  /**
   * Withdrawing the walks consent (FR-A5, ADR-0045): every walk, and every ad
   * hoc tour — those were made from walks. Runs in the withdraw transaction.
   */
  async purgeWalks(userId: string, trx: Transaction<Database>): Promise<void> {
    await trx.deleteFrom("activities").where("owner_id", "=", userId).execute();
    await trx
      .deleteFrom("dismissed_walks")
      .where("owner_id", "=", userId)
      .execute();
    await trx
      .deleteFrom("tours")
      .where("owner_id", "=", userId)
      .where("origin", "=", "adhoc")
      .execute();
  }
}
