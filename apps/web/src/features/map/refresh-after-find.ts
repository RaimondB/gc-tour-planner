// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { QueryClient } from "@tanstack/react-query";
import { TOUR_FOOTPRINTS_KEY } from "../tours/saved-tour-footprints.js";

/**
 * After a cache is marked or unmarked found: refresh everything that shows
 * finds. Besides the caches themselves, every saved-tour read carries find
 * counts (FR-P2.6), and a tour's detail never goes stale by itself.
 */
export function refreshAfterFind(qc: QueryClient, cacheId: number): void {
  for (const queryKey of [
    ["caches"],
    ["cache-detail", cacheId],
    // Every tour, not just the open one: the cache can be in others too.
    ["tour"],
    ["tours"],
    TOUR_FOOTPRINTS_KEY,
  ])
    void qc.invalidateQueries({ queryKey });
}
