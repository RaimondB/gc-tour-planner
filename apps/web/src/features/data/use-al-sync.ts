// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdventureLabSyncStatus } from "@gctp/shared/adventure-labs";
import { getAdventureLabSyncStatus, syncAdventureLabs } from "../../lib/api.js";
import { cachesChanged } from "../../lib/refresh.js";

export interface AreaCircle {
  center: [number, number];
  radiusM: number;
}

export interface AlSync {
  start: (area: AreaCircle) => void;
  running: boolean;
  status: AdventureLabSyncStatus | null;
  /** Couldn't enqueue (sync off, offline…). */
  startError: string | null;
}

/**
 * One Adventure Lab area sync at a time (FR-I19, FR-I22), held above the
 * panel so the "Your caches" panel and the stale-data notice share its
 * progress, and closing the panel doesn't lose it. When the sync ends, the
 * caches, the saved tours and the coverage of every area are refetched.
 */
export function useAlSync(): AlSync {
  const queryClient = useQueryClient();
  const [jobId, setJobId] = useState<string | null>(null);

  const startMutation = useMutation({
    mutationFn: (area: AreaCircle) =>
      syncAdventureLabs({
        center: area.center,
        radiusM: Math.min(50_000, Math.max(1, Math.round(area.radiusM))),
      }),
    onSuccess: (res) => setJobId(res.jobId),
  });

  const status = useQuery({
    queryKey: ["al-sync", jobId],
    queryFn: () => getAdventureLabSyncStatus(jobId as string),
    enabled: jobId !== null,
    refetchInterval: (q) => {
      const phase = q.state.data?.phase;
      return phase === "done" || phase === "failed" ? false : 1500;
    },
  });

  const phase = status.data?.phase;
  const finished = phase === "done" || phase === "failed";
  useEffect(() => {
    if (!finished) return;
    void cachesChanged(queryClient);
    void queryClient.invalidateQueries({ queryKey: ["al-coverage"] });
  }, [finished, queryClient]);

  const { mutate } = startMutation;
  const start = useCallback(
    (area: AreaCircle) => {
      setJobId(null);
      mutate(area);
    },
    [mutate],
  );

  return {
    start,
    running: startMutation.isPending || (jobId !== null && !finished),
    status: jobId !== null ? (status.data ?? null) : null,
    startError: startMutation.isError
      ? startMutation.error instanceof Error
        ? startMutation.error.message
        : "Couldn't start the update."
      : null,
  };
}
