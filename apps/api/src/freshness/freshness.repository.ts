// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import type { Database } from "@gctp/db";
import { type Kysely, sql } from "kysely";
import { DATA_AT } from "../caches/data-date.js";
import { KYSELY } from "../database/database.tokens.js";

/**
 * The user's data version (ADR-0053): what their tour and walk reads are
 * built from, as one string — per table the row count (deletes) and the
 * latest change (inserts, and updates through the `updated_at` triggers),
 * the latest find (a walk's outcomes follow it) and how many finds were marked
 * by hand (an official find that takes one over changes only its source,
 * ADR-0057), the caches' count and latest data date (outcomes turn from "not
 * synced yet" with it; a tour's gone caches follow the count, ADR-0056), when
 * an import last wrote a cache (a file older than the newest one can archive a
 * cache without moving the latest data date), how many are probably archived
 * (ADR-0058), and which finds count (ADR-0057). A few aggregates over the
 * user's own rows, by the owner indexes — far cheaper than the reads.
 */
@Injectable()
export class FreshnessRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<Database>) {}

  async version(ownerId: string): Promise<string> {
    const res = await sql<{ v: string }>`
      SELECT concat_ws('|',
        (SELECT count(*) || '@' || coalesce(max(updated_at)::text, '')
           FROM tours WHERE owner_id = ${ownerId}),
        (SELECT count(*) || '@' || coalesce(max(updated_at)::text, '')
           FROM activities WHERE owner_id = ${ownerId}),
        (SELECT count(*) || '@' || coalesce(max(found_at)::text, '')
                || '~' || count(*) FILTER (WHERE source = 'manual')
           FROM cache_finds WHERE user_id = ${ownerId}),
        (SELECT count(*) || '@' || coalesce(max(${DATA_AT})::text, '')
                || '~' || coalesce(max(last_seen_at)::text, '')
                || '~' || count(probably_archived_at)
           FROM caches c WHERE owner_id = ${ownerId}),
        (SELECT found_source FROM users WHERE id = ${ownerId})
      ) AS v
    `.execute(this.db);
    return res.rows[0]!.v;
  }
}
