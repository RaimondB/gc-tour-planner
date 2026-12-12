// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SavedTourFootprint } from "@gctp/shared/tours";
import { listTourFootprints } from "../../lib/api.js";
import { useOnline } from "../shell/ConnectivityProvider.js";

/** A saved tour as the map refers to it (ADR-0047). */
export interface SavedTourRef {
  id: string;
  name: string;
}

/** The saved tours each cache is in (a cache can be in more than one). */
export function toursByCacheId(
  footprints: readonly SavedTourFootprint[],
): Map<number, SavedTourRef[]> {
  const out = new Map<number, SavedTourRef[]>();
  for (const f of footprints) {
    const ref = { id: f.id, name: f.name };
    for (const id of new Set(f.cacheIds)) {
      const list = out.get(id);
      if (list) list.push(ref);
      else out.set(id, [ref]);
    }
  }
  return out;
}

/** Per saved tour, how many of `cacheIds` it holds — most first. */
export interface SkippedByTour extends SavedTourRef {
  count: number;
}

/**
 * Which caches of the current search discovery skips because they're in a
 * saved tour (ADR-0038), grouped by tour for the *Pick a cluster* note
 * (ADR-0047). A cache in two tours counts for the first (newest) one only, so
 * the counts add up to the caches skipped.
 */
export function skippedBySavedTour(
  cacheIds: Iterable<number>,
  footprints: readonly SavedTourFootprint[],
): { total: number; tours: SkippedByTour[] } {
  const byCache = toursByCacheId(footprints);
  const counts = new Map<string, SkippedByTour>();
  let total = 0;
  for (const id of new Set(cacheIds)) {
    const tour = byCache.get(id)?.[0];
    if (!tour) continue;
    total += 1;
    const c = counts.get(tour.id);
    if (c) c.count += 1;
    else counts.set(tour.id, { ...tour, count: 1 });
  }
  return {
    total,
    tours: [...counts.values()].sort((a, b) => b.count - a.count),
  };
}

export const TOUR_FOOTPRINTS_KEY = ["tour-footprints"] as const;

/**
 * The user's saved-tour footprints (route + caches), online only. Fetched
 * whether or not the map draws them: the *Pick a cluster* note and the cache
 * popup use them too. Shares one query across consumers.
 */
export function useSavedTourFootprints(): {
  footprints: readonly SavedTourFootprint[];
  byCacheId: Map<number, SavedTourRef[]>;
} {
  const online = useOnline();
  const query = useQuery({
    queryKey: TOUR_FOOTPRINTS_KEY,
    queryFn: () => listTourFootprints(),
    enabled: online,
  });
  const footprints = useMemo(
    () => (online ? (query.data ?? []) : []),
    [online, query.data],
  );
  const byCacheId = useMemo(() => toursByCacheId(footprints), [footprints]);
  return { footprints, byCacheId };
}
