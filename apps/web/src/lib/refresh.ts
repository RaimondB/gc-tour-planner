// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  CancelledError,
  type FetchQueryOptions,
  type QueryClient,
} from "@tanstack/react-query";

export const TOUR_FOOTPRINTS_KEY = ["tour-footprints"] as const;
/** Every tour's walks; one tour's have its id behind this. */
export const TOUR_WALKS_KEY = ["tour-walks"] as const;

/**
 * The user's caches changed: a find, an import or an Adventure Lab sync.
 * Refreshes everything that shows them, on every page. Besides the caches
 * themselves, every saved-tour read carries which of its caches are found
 * (FR-P2.6) or archived (FR-P2.5), and a tour's detail never goes stale by
 * itself. A walk's results follow the finds and the caches' data dates
 * (ADR-0044). With `cacheId`, only that cache changed.
 *
 * Resolves when what is on screen has loaded again: true when all of it did.
 */
export async function cachesChanged(
  qc: QueryClient,
  cacheId?: number,
): Promise<boolean> {
  const keys = [
    ["caches"],
    cacheId === undefined ? ["cache-detail"] : ["cache-detail", cacheId],
    // Every tour, not just the open one: the cache can be in others too.
    ["tour"],
    ["tours"],
    TOUR_FOOTPRINTS_KEY,
    TOUR_WALKS_KEY,
  ];
  await Promise.all(
    keys.map((queryKey) => {
      restartLoads(qc, queryKey);
      return qc.invalidateQueries({ queryKey });
    }),
  );
  return keys.every((queryKey) =>
    qc
      .getQueryCache()
      .findAll({ queryKey, type: "active" })
      .every((query) => !query.state.isInvalidated),
  );
}

/**
 * The connection is back after a check of it failed: what is on screen and
 * couldn't be loaded meanwhile is loaded again. Otherwise "No caches here yet"
 * stays after a short drop that never showed as offline (FR-W4).
 */
export async function reloadFailed(qc: QueryClient): Promise<void> {
  await qc.refetchQueries(
    { type: "active", predicate: ({ state }) => state.status === "error" },
    { cancelRefetch: false },
  );
}

/**
 * `fetchQuery` for who waits for the answer itself. A refresh on the way cuts
 * the load short (silently) and starts it again; this then waits for the new
 * load. Any other cut ends it, such as another account signing in.
 */
export async function loadThroughRefreshes<T>(
  qc: QueryClient,
  query: FetchQueryOptions<T>,
): Promise<T> {
  for (;;) {
    try {
      return await qc.fetchQuery(query);
    } catch (err) {
      if (!(err instanceof CancelledError && err.silent)) throw err;
    }
  }
}

/**
 * A load on its way may bring an answer from before the change. Refreshing
 * only restarts it when it is on screen and has data already; a first load
 * would go on. A component on screen gets the new answer by itself; who waits
 * for the load needs `loadThroughRefreshes`.
 */
function restartLoads(qc: QueryClient, queryKey: readonly unknown[]): void {
  for (const query of qc.getQueryCache().findAll({ queryKey })) {
    if (query.state.fetchStatus === "idle") continue;
    if (query.isActive() && query.state.data !== undefined) continue;
    void query.cancel({ silent: true });
    void query.fetch().catch(() => {
      /* the query keeps the error, for whoever shows it */
    });
  }
}
