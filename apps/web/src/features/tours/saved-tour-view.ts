// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { CacheSummaryDTO, CacheType } from "@gctp/shared/caches";

/**
 * Build map-ready cache summaries from a saved tour's denormalised snapshots.
 * Snapshots carry only identity + location, so the live-only fields (disabled,
 * solved, stages, parking, tool) default off — enough to render the marker when
 * re-opening a saved tour, even if the cache row is gone (FR-P1.3). Finds come
 * from the tour's `foundCacheIds`: a found cache the search leaves out is drawn
 * from here, and its popup must offer *Unmark*, not *Mark*.
 */
export function tourCachesToSummaries(
  snaps: readonly {
    id: number;
    code: string;
    type: string;
    name: string;
    location: CacheSummaryDTO["location"];
  }[],
  foundCacheIds: readonly number[] = [],
): CacheSummaryDTO[] {
  const found = new Set(foundCacheIds);
  return snaps.map((s) => ({
    id: s.id,
    code: s.code,
    name: s.name,
    type: s.type as CacheType,
    location: s.location,
    disabled: false,
    solved: false,
    foundByMe: found.has(s.id),
    stageCount: 0,
    parkingPoints: [],
    requiresTool: false,
    // Snapshots don't store the adventure deep-link / stage metadata; a live
    // re-fetch repopulates them. Null is fine — the marker still renders for a
    // saved Adventure Lab stop.
    adventureId: null,
    stageSequence: null,
    stageTotal: null,
    adventureSequential: null,
    dataDate: null,
  }));
}
