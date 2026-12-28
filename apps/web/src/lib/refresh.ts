// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * What the app keeps of the user's caches, finds, walks and saved tours, and
 * what to do with it when one of those changes. This is the only place that
 * knows which screens a change touches: a change calls `cachesChanged`,
 * `toursChanged`, `tourEdited` or `tourRemoved`, and lists nothing itself. A
 * new read of this data gets its key here, and its place in those lists.
 */

import {
  CancelledError,
  type FetchQueryOptions,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  SavedTourDetail,
  SavedTourFootprint,
  SavedTourSummary,
} from "@gctp/shared/tours";

/** Every list and grid of caches; what they search for is behind this. */
export const CACHES_KEY = ["caches"] as const;
const CACHE_DETAILS_KEY = ["cache-detail"] as const;
export const cacheDetailKey = (cacheId: number) =>
  [...CACHE_DETAILS_KEY, cacheId] as const;
/** Parkings for a set of caches, with the walk from each. */
export const PARKING_OPTIONS_KEY = ["parking-options"] as const;
/** The list of saved tours. */
export const TOURS_KEY = ["tours"] as const;
/** How the last walk of each tour went. Refreshed with the list. */
export const WALK_OUTINGS_KEY = [...TOURS_KEY, "outings"] as const;
const TOUR_DETAILS_KEY = ["tour"] as const;
/** One saved tour with its plan: large, and never old by itself. */
export const tourKey = (tourId: string | null) =>
  [...TOUR_DETAILS_KEY, tourId] as const;
/** The saved tours on the map. */
export const TOUR_FOOTPRINTS_KEY = ["tour-footprints"] as const;
const ALL_TOUR_WALKS_KEY = ["tour-walks"] as const;
export const tourWalksKey = (tourId: string | null) =>
  [...ALL_TOUR_WALKS_KEY, tourId] as const;

/** Everything that shows a saved tour or its walks: one tour's, or all. */
const tourKeys = (tourId?: string): QueryKey[] => [
  tourId === undefined ? TOUR_DETAILS_KEY : tourKey(tourId),
  TOURS_KEY,
  TOUR_FOOTPRINTS_KEY,
  tourId === undefined ? ALL_TOUR_WALKS_KEY : tourWalksKey(tourId),
];

/**
 * The user's caches changed: a find, an import, an Adventure Lab sync or
 * another position. Refreshes everything that shows them, on every page.
 * Besides the caches themselves, every saved-tour read carries which of its
 * caches are found (FR-P2.6) or archived (FR-P2.5), and a tour's detail never
 * goes stale by itself. A walk's results follow the finds and the caches' data
 * dates (ADR-0044). With `foundId`, only whether that cache is found changed.
 *
 * Resolves when the caches and tours on screen have loaded again: true when all
 * of them did.
 */
export async function cachesChanged(
  qc: QueryClient,
  foundId?: number,
): Promise<boolean> {
  // Not waited for: no find shows in it.
  if (foundId === undefined) void refresh(qc, [PARKING_OPTIONS_KEY]);
  const keys = [
    CACHES_KEY,
    foundId === undefined ? CACHE_DETAILS_KEY : cacheDetailKey(foundId),
    // Every tour, not just the open one: the cache can be in others too.
    ...tourKeys(),
  ];
  await refresh(qc, keys);
  return keys.every((queryKey) =>
    qc
      .getQueryCache()
      .findAll({ queryKey, type: "active" })
      .every((query) => !query.state.isInvalidated),
  );
}

/**
 * Saved tours or their walks changed: a walk was imported, deleted or got
 * another result, or a tour was added. With `tourId`, only that tour. Resolves
 * when what is on screen has loaded again, or couldn't be.
 */
export async function toursChanged(
  qc: QueryClient,
  tourId?: string,
): Promise<void> {
  await refresh(qc, tourKeys(tourId));
}

/**
 * Only this about a tour changed, and the server has it. It is changed in what
 * is loaded, and nothing is loaded for it: the tour itself is large.
 */
export function tourEdited(
  qc: QueryClient,
  tourId: string,
  edit: Partial<Pick<SavedTourSummary, "name" | "isShared" | "hasPreview">>,
): void {
  const edited = <T extends { id: string }>(tour: T): T =>
    tour.id === tourId ? { ...tour, ...edit } : tour;
  changeLoaded<SavedTourDetail>(qc, tourKey(tourId), edited);
  changeLoaded<SavedTourSummary[]>(qc, TOURS_KEY, (list) => list.map(edited));
  // Of these three the map has only the name.
  if (edit.name !== undefined)
    changeLoaded<SavedTourFootprint[]>(qc, TOUR_FOOTPRINTS_KEY, (list) =>
      list.map(edited),
    );
}

/** A tour is gone, and its walks with it. */
export function tourRemoved(qc: QueryClient, tourId: string): void {
  qc.removeQueries({ queryKey: tourKey(tourId) });
  qc.removeQueries({ queryKey: tourWalksKey(tourId) });
  void refresh(qc, [TOURS_KEY, TOUR_FOOTPRINTS_KEY]);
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

/** Load again what is on screen; the rest when it is shown. */
async function refresh(
  qc: QueryClient,
  keys: readonly QueryKey[],
): Promise<void> {
  await Promise.all(
    keys.map((queryKey) => {
      // Refreshing restarts only these itself; a first load would go on.
      for (const query of qc.getQueryCache().findAll({ queryKey }))
        if (!query.isActive() || query.state.data === undefined)
          restartLoad(query);
      return qc.invalidateQueries({ queryKey });
    }),
  );
}

/**
 * Change what is loaded and keep the rest of it as it was: how old it is, and
 * whether it still has to be loaded again.
 */
function changeLoaded<T>(
  qc: QueryClient,
  queryKey: QueryKey,
  change: (data: T) => T,
): void {
  const query = qc.getQueryCache().find<T>({ queryKey });
  if (!query) return;
  const { data } = query.state;
  if (data !== undefined) query.setState({ data: change(data) });
  restartLoad(query);
}

/**
 * A load on its way may bring an answer from before the change. A component on
 * screen gets the new answer by itself; who waits for the load needs
 * `loadThroughRefreshes`.
 */
function restartLoad<T>(query: Query<T>): void {
  if (query.state.fetchStatus === "idle") return;
  void query.cancel({ silent: true });
  void query.fetch().catch(() => {
    /* the query keeps the error, for whoever shows it */
  });
}
