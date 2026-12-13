// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import type { Database } from "@gctp/db";
import { sql, type Kysely } from "kysely";
import { KYSELY } from "../../database/database.tokens.js";
import type { Circle } from "./sync-tiles.js";

/** Covered circles are personal data (where a user plans): kept this long. */
export const SYNC_AREA_RETENTION_DAYS = 60;

/** A circle as a 4326 polygon (geodesic radius in metres). */
const circleSql = (c: Circle) =>
  sql`ST_Buffer(ST_SetSRID(ST_MakePoint(${c.center[0]}, ${c.center[1]}), 4326)::geography, ${c.radiusM}, 'quad_segs=16')::geometry`;

/**
 * Adventure Lab sync coverage (FR-I22, ADR-0049): the circles a user's area
 * syncs fetched completely, and how much of an area they cover.
 */
@Injectable()
export class AdventureLabSyncCoverageRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<Database>) {}

  /** Record a fully fetched circle, and drop every row past retention. */
  async record(ownerId: string, circle: Circle): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto("adventure_lab_sync_areas")
        .values({ owner_id: ownerId, area: circleSql(circle) })
        .execute();
      await trx
        .deleteFrom("adventure_lab_sync_areas")
        .where(
          "synced_at",
          "<",
          sql<Date>`now() - make_interval(days => ${SYNC_AREA_RETENTION_DAYS})`,
        )
        .execute();
    });
  }

  /**
   * Share (0–1) of `area` covered by the owner's syncs within `windowDays`,
   * plus the latest sync touching the area at all (null when none is kept).
   * Index: GIST on `area` (ST_Intersects), (owner_id, synced_at) for the window.
   */
  async coverage(
    ownerId: string,
    area: Circle,
    windowDays: number,
  ): Promise<{ coveredFraction: number; lastSyncedAt: Date | null }> {
    const { rows } = await sql<{
      fraction: number | null;
      last: Date | null;
    }>`
      WITH target AS (SELECT ${circleSql(area)} AS g),
      touching AS (
        SELECT a.area, a.synced_at
        FROM adventure_lab_sync_areas a, target t
        WHERE a.owner_id = ${ownerId} AND ST_Intersects(a.area, t.g)
      ),
      fresh AS (
        SELECT ST_Union(area) AS u FROM touching
        WHERE synced_at > now() - make_interval(days => ${windowDays})
      )
      SELECT
        (SELECT ST_Area(ST_Intersection(f.u, t.g)::geography) / NULLIF(ST_Area(t.g::geography), 0)
           FROM fresh f, target t WHERE f.u IS NOT NULL) AS fraction,
        (SELECT max(synced_at) FROM touching) AS last
    `.execute(this.db);
    const r = rows[0];
    return {
      coveredFraction: Math.min(1, Math.max(0, Number(r?.fraction ?? 0))),
      lastSyncedAt: r?.last ?? null,
    };
  }
}
