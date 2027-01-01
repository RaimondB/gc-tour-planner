// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * What the app keeps of the user's caches, finds, walks and saved tours, and
 * what to do with it when one of those changes. This is the only place that
 * knows which screens a change touches: a change calls `findsChanged`,
 * `cachesChanged`, `toursChanged`, `tourEdited` or `tourRemoved`, and lists
 * nothing itself. A new read of this data gets its key here, and its place in
 * those lists.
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
import type { CacheSummaryDTO } from "@gctp/shared/caches";
import type { ListCachesParams } from "./api.js";
import { withFinds } from "./with-finds.js";

/**
 * Every list and grid of caches. Behind it: what a list searches for
 * (`ListCachesParams`), "by-ids" with the ids, or the name of a grid.
 */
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
 * The server has these finds (cache id → found), and they count. Only those
 * caches change in the lists that are loaded: a list can hold thousands. Loaded
 * again are:
 * - lists that were loading or outdated: their answer may be from before the
 *   find, or miss something else;
 * - lists without found caches that lack one that is no longer found: only the
 *   server knows whether it belongs there;
 * - the grids, which count caches, and the walks with the last one of each
 *   tour, whose results follow the finds, also for caches outside the tour;
 * - the saved tours that hold one of these caches, for their counts.
 *
 * Resolves as `cachesChanged` does.
 */
export async function findsChanged(
  qc: QueryClient,
  finds: ReadonlyMap<number, boolean>,
): Promise<boolean> {
  const keys: QueryKey[] = [
    ...[...finds.keys()].map(cacheDetailKey),
    ALL_TOUR_WALKS_KEY,
  ];
  const queries = qc.getQueryCache();
  for (const query of queries.findAll({ queryKey: CACHES_KEY })) {
    const before = upToDate(query as Query<CacheList>);
    const caches = before && listAfter(query.queryKey, before.caches, finds);
    if (!caches) keys.push(query.queryKey);
    else if (caches !== before.caches)
      query.setState({ data: { ...before, caches } });
  }

  const holdsOne = (cacheIds: readonly number[]) =>
    cacheIds.some((id) => finds.has(id));
  for (const query of queries.findAll({ queryKey: TOUR_DETAILS_KEY })) {
    const tour = upToDate(query as Query<SavedTourDetail>);
    if (!tour || holdsOne(tour.plan.orderedCacheIds)) keys.push(query.queryKey);
  }
  const footprints = queries.find<SavedTourFootprint[]>({
    queryKey: TOUR_FOOTPRINTS_KEY,
  });
  const tours = footprints && upToDate(footprints);
  if (!tours || tours.some((tour) => holdsOne(tour.cacheIds)))
    keys.push(TOURS_KEY, TOUR_FOOTPRINTS_KEY);
  else keys.push(WALK_OUTINGS_KEY);

  return refreshed(qc, keys);
}

/**
 * The user's caches changed: an import, an Adventure Lab sync, another
 * position, or finds that `findsChanged` can't work out, because they don't
 * count or their cache is gone. Refreshes everything that shows them, on every
 * page.
 * Besides the caches themselves, every saved-tour read carries which of its
 * caches are found (FR-P2.6) or archived (FR-P2.5), and a tour's detail never
 * goes stale by itself. A walk's results follow the finds and the caches' data
 * dates (ADR-0044). With `foundIds`, only whether those are found changed.
 *
 * Resolves when the caches and tours on screen have loaded again: true when all
 * of them did.
 */
export async function cachesChanged(
  qc: QueryClient,
  foundIds?: readonly number[],
): Promise<boolean> {
  // Not waited for: no find shows in it.
  if (!foundIds) void refresh(qc, [PARKING_OPTIONS_KEY]);
  return refreshed(qc, [
    CACHES_KEY,
    ...(foundIds ? foundIds.map(cacheDetailKey) : [CACHE_DETAILS_KEY]),
    // Every tour, not just the open one: the cache can be in others too.
    ...tourKeys(),
  ]);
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

/**
 * The server's copy of a tour came in for something else, such as saving its
 * map. Where the tour is loaded it shows this one too; the same copy changes
 * nothing.
 */
export function tourLoaded(qc: QueryClient, tour: SavedTourDetail): void {
  qc.setQueryData<SavedTourDetail>(
    tourKey(tour.id),
    (loaded) => loaded && tour,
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

/** `refresh`, and whether all of it that is on screen has loaded again. */
async function refreshed(
  qc: QueryClient,
  keys: readonly QueryKey[],
): Promise<boolean> {
  await refresh(qc, keys);
  return keys.every((queryKey) =>
    qc
      .getQueryCache()
      .findAll({ queryKey, type: "active" })
      .every((query) => !query.state.isInvalidated),
  );
}

type CacheList = { caches: readonly CacheSummaryDTO[] };

/** What is loaded, when nothing newer is asked for or on its way. */
function upToDate<T>({ state }: Query<T>): T | undefined {
  return state.fetchStatus === "idle" && !state.isInvalidated
    ? state.data
    : undefined;
}

/**
 * The caches of a list after these finds: the same array when none is in it.
 * Undefined when only the server can tell.
 */
function listAfter(
  [, search]: QueryKey,
  caches: readonly CacheSummaryDTO[],
  finds: ReadonlyMap<number, boolean>,
): readonly CacheSummaryDTO[] | undefined {
  if (search === "by-ids") return withFinds(caches, finds);
  if (typeof search !== "object" || search === null) return undefined; // a grid
  if (!(search as ListCachesParams).excludeFound)
    return withFinds(caches, finds);
  const ids = new Set(caches.map((c) => c.id));
  for (const [id, found] of finds) if (!found && !ids.has(id)) return undefined;
  return caches.some((c) => finds.get(c.id))
    ? caches.filter((c) => !finds.get(c.id))
    : caches;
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
