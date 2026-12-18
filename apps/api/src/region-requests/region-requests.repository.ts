// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import type { Database } from "@gctp/db";
import { sql, type Kysely } from "kysely";
import { KYSELY } from "../database/database.tokens.js";
import type { RequestCircle } from "./demand.js";

/** ~200 m at mid latitudes: plenty for a country-scale outline on the web. */
const SIMPLIFY_DEG = 0.002;

/** A request's circle as a geometry, for area and cover tests. */
const circleSql = (lat: number, lon: number, radiusM: number) =>
  sql`ST_Buffer(ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326)::geography, ${radiusM})::geometry`;

/** The union of all covered regions (NULL when none are loaded). */
const coverageUnion = sql`(SELECT ST_Union(geom::geometry) FROM coverage_areas)`;

export interface CoverageRow {
  region: string;
  name: string;
  geometry: string;
}

export interface StoredRequest {
  id: string;
  email: string;
  lat: number;
  lon: number;
  radius_m: number;
  created_at: Date;
  covered_now: number;
}

/** Coverage outlines and region requests (FR-R1–R4, ADR-0054). */
@Injectable()
export class RegionRequestsRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<Database>) {}

  // ---- coverage ---------------------------------------------------------------

  /** Replace the covered regions with these outlines (WKT MULTIPOLYGON). */
  async replaceCoverage(
    regions: readonly { region: string; name: string; wkt: string }[],
  ): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const keep = regions.map((r) => r.region);
      let del = trx.deleteFrom("coverage_areas");
      if (keep.length) del = del.where("region", "not in", keep);
      await del.execute();
      for (const r of regions) {
        const geom = sql<string>`ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_GeomFromText(${r.wkt}, 4326)), 3))::geography`;
        await trx
          .insertInto("coverage_areas")
          .values({ region: r.region, name: r.name, geom })
          .onConflict((oc) =>
            oc
              .column("region")
              .doUpdateSet({ name: r.name, geom, loaded_at: sql`now()` }),
          )
          .execute();
      }
    });
  }

  /** The outlines, simplified for the map, as GeoJSON text. */
  async coverage(): Promise<CoverageRow[]> {
    const res = await sql<CoverageRow>`
      SELECT region, name,
        ST_AsGeoJSON(ST_Multi(ST_SimplifyPreserveTopology(geom::geometry, ${SIMPLIFY_DEG})), 5) AS geometry
      FROM coverage_areas ORDER BY region
    `.execute(this.db);
    return res.rows;
  }

  /** How much of a circle is covered (0–1), and whether all of it is. */
  async circleCoverage(
    lat: number,
    lon: number,
    radiusM: number,
  ): Promise<{ covers: boolean; fraction: number }> {
    const res = await sql<{ covers: boolean | null; fraction: number | null }>`
      WITH c AS (SELECT ${circleSql(lat, lon, radiusM)} AS circle, ${coverageUnion} AS u)
      SELECT ST_Covers(u, circle) AS covers,
        ST_Area(ST_Intersection(u, circle)) / ST_Area(circle) AS fraction
      FROM c
    `.execute(this.db);
    const row = res.rows[0];
    return {
      covers: row?.covers ?? false,
      fraction: Math.min(1, Math.max(0, Number(row?.fraction ?? 0))),
    };
  }

  /** For each `[lat, lon]`, whether it lies inside a covered region. */
  async pointsCovered(points: readonly [number, number][]): Promise<boolean[]> {
    if (points.length === 0) return [];
    const res = await sql<{ i: number; covered: boolean | null }>`
      WITH u AS (SELECT ${coverageUnion} AS u)
      SELECT p.i::int AS i,
        ST_Covers(u.u, ST_SetSRID(ST_MakePoint(p.lon, p.lat), 4326)) AS covered
      FROM unnest(${sql.val(points.map((p) => p[0]))}::float8[],
                  ${sql.val(points.map((p) => p[1]))}::float8[])
        WITH ORDINALITY AS p(lat, lon, i), u
    `.execute(this.db);
    const out = new Array<boolean>(points.length).fill(false);
    for (const r of res.rows) out[r.i - 1] = r.covered === true;
    return out;
  }

  // ---- requests ---------------------------------------------------------------

  /**
   * Store a request. A circle of the same email that overlaps it is replaced
   * (the person refines their ask); beyond `maxPerEmail` live requests,
   * nothing is stored and `false` comes back.
   */
  async insert(
    r: {
      email: string;
      lat: number;
      lon: number;
      radiusM: number;
      withdrawHash: string;
      consentVersion: string;
      coveredAtRequest: number;
    },
    maxPerEmail: number,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      // Serialise one email's requests, so two at once can't both pass the cap.
      await sql`SELECT pg_advisory_xact_lock(hashtext(lower(${r.email})))`.execute(
        trx,
      );
      const point = sql<string>`ST_SetSRID(ST_MakePoint(${r.lon}, ${r.lat}), 4326)::geography`;
      await trx
        .deleteFrom("region_requests")
        .where("email", "=", r.email)
        .where(
          sql<boolean>`ST_DWithin(center, ${point}, radius_m + ${r.radiusM})`,
        )
        .execute();
      const { n } = await trx
        .selectFrom("region_requests")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("email", "=", r.email)
        .executeTakeFirstOrThrow();
      if (Number(n) >= maxPerEmail) return false;
      await trx
        .insertInto("region_requests")
        .values({
          email: r.email,
          center: point,
          radius_m: Math.round(r.radiusM),
          withdraw_hash: r.withdrawHash,
          consent_version: r.consentVersion,
          covered_at_request: r.coveredAtRequest,
        })
        .execute();
      return true;
    });
  }

  async withdraw(withdrawHash: string): Promise<boolean> {
    const res = await this.db
      .deleteFrom("region_requests")
      .where("withdraw_hash", "=", withdrawHash)
      .executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  }

  /** Every live request's circle, for the public demand (never sent as such). */
  async circles(): Promise<RequestCircle[]> {
    const res = await sql<RequestCircle>`
      SELECT email, ST_Y(center::geometry) AS lat, ST_X(center::geometry) AS lon,
        radius_m AS "radiusM"
      FROM region_requests
    `.execute(this.db);
    return res.rows;
  }

  /** Delete requests made before `cutoff` (the retention limit). */
  async purgeBefore(cutoff: Date): Promise<number> {
    const res = await this.db
      .deleteFrom("region_requests")
      .where("created_at", "<", cutoff)
      .executeTakeFirst();
    return Number(res.numDeletedRows);
  }

  // ---- operator ---------------------------------------------------------------

  async counts(): Promise<{ total: number; emails: number }> {
    const row = await this.db
      .selectFrom("region_requests")
      .select([
        (eb) => eb.fn.countAll<string>().as("total"),
        sql<string>`count(DISTINCT email)`.as("emails"),
      ])
      .executeTakeFirstOrThrow();
    return { total: Number(row.total), emails: Number(row.emails) };
  }

  /**
   * Requests ready for their one email (FR-R4): at least `threshold` of the
   * circle is now covered, and more than when it was made — a region came.
   */
  async ready(threshold: number): Promise<StoredRequest[]> {
    const res = await sql<StoredRequest>`
      WITH u AS (SELECT ${coverageUnion} AS u),
      r AS (
        SELECT r.id, r.email, ST_Y(r.center::geometry) AS lat, ST_X(r.center::geometry) AS lon,
          r.radius_m, r.created_at, r.covered_at_request,
          ST_Buffer(r.center, r.radius_m)::geometry AS circle
        FROM region_requests r
      )
      SELECT r.id, r.email, r.lat, r.lon, r.radius_m, r.created_at,
        ST_Area(ST_Intersection(u.u, r.circle)) / ST_Area(r.circle) AS covered_now
      FROM r, u
      WHERE u.u IS NOT NULL
        AND ST_Intersects(u.u, r.circle)
        AND ST_Area(ST_Intersection(u.u, r.circle)) / ST_Area(r.circle) >= ${threshold}
        AND ST_Area(ST_Intersection(u.u, r.circle)) / ST_Area(r.circle) > r.covered_at_request + 0.01
      ORDER BY r.created_at
    `.execute(this.db);
    return res.rows.map((r) => ({ ...r, covered_now: Number(r.covered_now) }));
  }

  async deleteByIds(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const res = await this.db
      .deleteFrom("region_requests")
      .where("id", "in", ids)
      .executeTakeFirst();
    return Number(res.numDeletedRows);
  }
}
