// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Stable BullMQ queue names. The same string is the Bull-Board route key
 * and the Redis key prefix, so don't rename without a migration window.
 */
export const QUEUE_WALKING_PRECOMPUTE = "walking-precompute";
/** Bulk Adventure Lab area import (FR-I15) — admin-triggered, runs off-request. */
export const QUEUE_ADVENTURE_LAB_IMPORT = "adventure-lab-import";
/** Garmin sync housekeeping (ADR-0052): forget a user at the sync service, daily reconciliation. */
export const QUEUE_GARMIN_HOUSEKEEPING = "garmin-housekeeping";
/** Daily purge of region requests past retention (FR-R4, ADR-0054). */
export const QUEUE_REGION_REQUESTS = "region-requests";
