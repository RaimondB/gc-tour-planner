// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import type { Database } from "@gctp/db";
import { type Kysely, sql } from "kysely";
import { KYSELY } from "../database/database.tokens.js";
import {
  type AreaHit,
  mainArea,
  mainPlace,
  type PlaceHit,
  sampleAlongRoute,
} from "./place-label.js";

/** A city/town is recognisable from further away than a village, so each group
 *  gets its own cap. Tunable; see ADR-0036. */
const MAJOR_KINDS = ["city", "town"] as const;
const MAJOR_CAP_M = 8_000;
const MINOR_CAP_M = 4_000;
/** Only used where no city, town or village is in range. */
const FALLBACK_KINDS = ["hamlet", "suburb"] as const;

/** Landuse kinds worth naming a tour after when most of it is inside one. */
const NAMED_AREA_KINDS = ["park", "forest"] as const;

/** Points taken along the route: one per 200 m on a 12 km walk. */
const SAMPLE_POINTS = 60;

/** Just under a degree of latitude, so the bbox never cuts into the cap. */
const M_PER_DEG = 110_000;

/**
 * Resolves a human "place" label for a tour from the OSM data the osm2pgsql pass
 * imports (`place_points` settlement nodes + named `landuse_polygons`), ADR-0036.
 * Read-only; both queries prefilter on the GIST index. Best-effort — the caller
 * treats any failure as "no label".
 */
@Injectable()
export class PlacesRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<Database>) {}

  /**
   * The place most of a route (`[lng, lat]`, start first) is in or around,
   * judged at points equally spaced along it:
   *  1. a *named* park / forest with more than half of the points **inside**;
   *  2. else each point picks its nearest city/town (within 8 km) or village
   *     (within 4 km), and the place with the most points wins; a tie goes to
   *     the place nearest the start. A point with none of those in range picks
   *     its nearest hamlet/suburb (within 4 km);
   *  3. else `null`.
   */
  async resolvePlaceLabel(
    route: readonly (readonly [number, number])[],
  ): Promise<string | null> {
    const points = sampleAlongRoute(route, SAMPLE_POINTS);
    if (points.length === 0) return null;
    return (
      mainArea(await this.areasContaining(points), points.length) ??
      mainPlace(await this.nearestPlaces(points, route[0]!))
    );
  }

  /** The points as rows `p(i, geom)`. */
  private rows(points: readonly (readonly [number, number])[]) {
    return sql`(
      SELECT u.i::int AS i, ST_SetSRID(ST_MakePoint(u.lng, u.lat), 4326) AS geom
      FROM unnest(${sql.val(points.map((p) => p[0]))}::float8[],
                  ${sql.val(points.map((p) => p[1]))}::float8[])
        WITH ORDINALITY AS u(lng, lat, i)
    ) AS p`;
  }

  /** Every named park/forest polygon each point is inside. */
  private async areasContaining(
    points: readonly (readonly [number, number])[],
  ): Promise<AreaHit[]> {
    const r = await sql<AreaHit>`
      SELECT p.i, l.osm_type || l.osm_id AS "polygonId", l.name,
             ST_Area(l.geom) AS area
      FROM ${this.rows(points)}
      JOIN landuse_polygons l ON l.geom && p.geom AND ST_Contains(l.geom, p.geom)
      WHERE l.name IS NOT NULL
        AND l.kind = ANY(${sql.val(NAMED_AREA_KINDS as readonly string[])}::text[])
    `.execute(this.db);
    return r.rows;
  }

  /** The place each point picks; points with nothing in range are left out. */
  private async nearestPlaces(
    points: readonly (readonly [number, number])[],
    start: readonly [number, number],
  ): Promise<PlaceHit[]> {
    const major = sql.val(MAJOR_KINDS as readonly string[]);
    const fallback = sql.val(FALLBACK_KINDS as readonly string[]);
    // A degree of longitude shrinks with latitude: without the cosine the bbox
    // would drop places east and west that are well within the cap.
    const r = await sql<PlaceHit>`
      SELECT p.i, n.osm_id::text AS "placeId", n.name,
             ST_Distance(
               n.geom::geography,
               ST_SetSRID(ST_MakePoint(${start[0]}, ${start[1]}), 4326)::geography
             ) AS "startMeters"
      FROM ${this.rows(points)}
      CROSS JOIN LATERAL (
        SELECT c.osm_id, c.name, c.geom
        FROM (
          SELECT pp.osm_id, pp.name, pp.place, pp.geom,
                 ST_Distance(pp.geom::geography, p.geom::geography) AS meters
          FROM place_points pp
          WHERE pp.geom && ST_Expand(
            p.geom,
            ${MAJOR_CAP_M / M_PER_DEG}::float8 / cos(radians(ST_Y(p.geom))),
            ${MAJOR_CAP_M / M_PER_DEG}::float8
          )
        ) c
        WHERE c.meters <= CASE WHEN c.place = ANY(${major}::text[])
                               THEN ${MAJOR_CAP_M}::float8
                               ELSE ${MINOR_CAP_M}::float8 END
        ORDER BY c.place = ANY(${fallback}::text[]), c.meters, c.osm_id
        LIMIT 1
      ) n
    `.execute(this.db);
    return r.rows;
  }
}
