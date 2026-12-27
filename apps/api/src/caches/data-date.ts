// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { sql } from "kysely";

/**
 * How current a cache's data is (FR-I22): when its file was exported, else when
 * an import last had it. For a query that names the caches table `c`.
 *
 * The SQL function `judge_probably_archived` (migration 1790500000000) has its
 * own copy: when this changes, that needs a migration.
 */
export const DATA_AT = sql<Date>`COALESCE(c.source_exported_at, c.last_seen_at)`;

/** The UTC day of {@link DATA_AT}, as `YYYY-MM-DD`. */
export const DATA_DATE = sql<string>`to_char(${DATA_AT} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
