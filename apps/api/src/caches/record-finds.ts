// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Database } from "@gctp/db";
import type { Caches } from "@gctp/shared";
import { type Kysely, sql } from "kysely";

/**
 * Records that the user found these caches, and returns how many finds are new.
 * A find that is there stays, except that an official one takes over the source
 * of one marked in GCTP, so that it still counts when the user counts official
 * finds only (ADR-0057). The caller checks that the caches are the user's.
 *
 * The SQL function `relink_cache_refs` (migration 1790400000000) also decides
 * which find wins, when a duplicate Adventure Lab stage is merged: the find of
 * the stage that stays. Sharing the rule with it needs a migration.
 */
export async function recordFinds(
  db: Kysely<Database>,
  userId: string,
  cacheIds: readonly number[],
  source: Caches.FindSource,
): Promise<number> {
  if (cacheIds.length === 0) return 0;
  const rows = await db
    .insertInto("cache_finds")
    .columns(["cache_id", "user_id", "source"])
    .expression(
      sql`SELECT cache_id, ${userId}::uuid, ${source}::text FROM unnest(${cacheIds}::bigint[]) AS c(cache_id)`,
    )
    .onConflict((oc) =>
      source === "manual"
        ? oc.columns(["cache_id", "user_id"]).doNothing()
        : oc
            .columns(["cache_id", "user_id"])
            .doUpdateSet({ source: (eb) => eb.ref("excluded.source") })
            .where("cache_finds.source", "=", "manual"),
    )
    // xmax is 0 for a new row, not for one that was taken over.
    .returning(sql<boolean>`(xmax = 0)`.as("inserted"))
    .execute();
  return rows.filter((r) => r.inserted).length;
}
