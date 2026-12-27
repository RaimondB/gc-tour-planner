// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Database } from "@gctp/db";
import type { Transaction } from "kysely";

/**
 * Removes what was worked out from where these caches were: their walking legs
 * in both directions and their landuse. Call it in the transaction that moves
 * them, and queue the walking precompute after it.
 *
 * It has to be removed, because the precompute skips what looks fresh: a leg
 * that is there, and a cache with a landuse stamp (migration 1779720000000).
 */
export async function clearPrecomputeOfMoved(
  tx: Transaction<Database>,
  cacheIds: readonly number[],
): Promise<void> {
  if (cacheIds.length === 0) return;
  await tx
    .deleteFrom("route_legs")
    .where((eb) =>
      eb.or([
        eb("from_cache_id", "in", cacheIds),
        eb("to_cache_id", "in", cacheIds),
      ]),
    )
    .execute();
  await tx
    .deleteFrom("cache_landuse")
    .where("cache_id", "in", cacheIds)
    .execute();
  await tx
    .updateTable("caches")
    .set({ landuse_scanned_at: null })
    .where("id", "in", cacheIds)
    .execute();
}
