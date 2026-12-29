// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ActivityDetail, ResolvedOutcome } from "@gctp/shared/activities";
import { listTourWalks } from "../../lib/api.js";
import { tourWalksKey } from "../../lib/refresh.js";

/** One visit of a cache on one of the opened tour's walks. */
export interface CacheWalkVisit {
  startedAt: string;
  minutes: number;
  passed: boolean;
  outcome: ResolvedOutcome;
}

/**
 * The opened saved tour's imported walks (ADR-0044), and per cache its visits
 * on them (newest walk first) for the cache popup. Online only — the walks are
 * not kept offline.
 */
export function useTourWalks(
  tourId: string | null,
  enabled: boolean,
): {
  walks: ActivityDetail[];
  visitsByCache: Map<number, CacheWalkVisit[]>;
} {
  const q = useQuery({
    queryKey: tourWalksKey(tourId),
    queryFn: () => listTourWalks(tourId as string),
    enabled: enabled && tourId !== null,
    staleTime: 60_000,
  });
  const walks = useMemo(() => q.data ?? [], [q.data]);
  const visitsByCache = useMemo(() => {
    const m = new Map<number, CacheWalkVisit[]>();
    for (const w of walks)
      for (const v of w.stats.visits) {
        const list = m.get(v.cacheId) ?? [];
        list.push({
          startedAt: w.startedAt,
          minutes: Math.round((v.leaveS - v.arriveS) / 60),
          passed: v.passed,
          outcome: v.outcome,
        });
        m.set(v.cacheId, list);
      }
    return m;
  }, [walks]);
  return { walks, visitsByCache };
}
