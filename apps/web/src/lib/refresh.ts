// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { QueryClient } from "@tanstack/react-query";

export const TOUR_FOOTPRINTS_KEY = ["tour-footprints"] as const;

/**
 * The user's caches changed: a find, an import or an Adventure Lab sync.
 * Refreshes everything that shows them, on every page. Besides the caches
 * themselves, every saved-tour read carries which of its caches are found
 * (FR-P2.6) or archived (FR-P2.5), and a tour's detail never goes stale by
 * itself. With `cacheId`, only that cache changed.
 */
export function cachesChanged(qc: QueryClient, cacheId?: number): void {
  for (const queryKey of [
    ["caches"],
    cacheId === undefined ? ["cache-detail"] : ["cache-detail", cacheId],
    // Every tour, not just the open one: the cache can be in others too.
    ["tour"],
    ["tours"],
    TOUR_FOOTPRINTS_KEY,
  ])
    void qc.invalidateQueries({ queryKey });
}
