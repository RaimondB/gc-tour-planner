// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect } from "react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdventureLabSyncStatus } from "@gctp/shared/adventure-labs";
import { ApiError, getAdventureLabSyncStatus } from "../../lib/api.js";
import { cachesChanged } from "../../lib/refresh.js";

/** The jobs that change the user's Adventure Labs; at most one of each. */
type AlJobKind = "sync" | "backfill";

/**
 * The last Adventure Lab job of this kind. Which one that is stays known when
 * its page closes, until the account changes; `AlJobFollower` watches it.
 */
export function useAlJob(kind: AlJobKind): {
  running: boolean;
  finished: boolean;
  status: AdventureLabSyncStatus | null;
  /** Null: another one is about to start. */
  follow: (jobId: string | null) => void;
} {
  const queryClient = useQueryClient();
  const { data: jobId } = useQuery<string | null>({
    queryKey: ["al-job", kind],
    queryFn: skipToken,
    initialData: null,
    gcTime: Infinity,
  });
  const job = useQuery({
    queryKey: ["al-sync", jobId],
    queryFn: () => getAdventureLabSyncStatus(jobId!),
    enabled: jobId !== null,
    refetchInterval: ({ state }) =>
      hasEnded(state.data, state.error) ? false : 1500,
  });
  const finished = jobId !== null && hasEnded(job.data, job.error);
  const follow = useCallback(
    (next: string | null) =>
      void queryClient.setQueryData(["al-job", kind], next),
    [queryClient, kind],
  );
  return {
    running: jobId !== null && !finished,
    finished,
    status: jobId === null ? null : (job.data ?? null),
    follow,
  };
}

/** Failed counts too: part of the work may be done. The server forgets old jobs. */
const hasEnded = (
  status: AdventureLabSyncStatus | undefined,
  error: Error | null,
): boolean =>
  status?.phase === "done" ||
  status?.phase === "failed" ||
  (error instanceof ApiError && error.status === 404);

/**
 * Above the pages: when an Adventure Lab job ends, whatever page is open by
 * then, everything that shows caches is refreshed once.
 */
export function AlJobFollower(): null {
  useRefreshAfter("sync");
  useRefreshAfter("backfill");
  return null;
}

function useRefreshAfter(kind: AlJobKind): void {
  const queryClient = useQueryClient();
  const { finished } = useAlJob(kind);
  useEffect(() => {
    if (!finished) return;
    void cachesChanged(queryClient);
    void queryClient.invalidateQueries({ queryKey: ["al-coverage"] });
  }, [finished, queryClient]);
}
