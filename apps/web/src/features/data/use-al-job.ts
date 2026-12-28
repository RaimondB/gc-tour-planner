// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdventureLabSyncStatus } from "@gctp/shared/adventure-labs";
import { getAdventureLabSyncStatus } from "../../lib/api.js";
import { cachesChanged } from "../../lib/refresh.js";

/**
 * Follow an Adventure Lab job that changes the user's caches on the server.
 * When it ends, everything that shows caches is refreshed once.
 */
export function useAlJob(jobId: string | null): {
  status: AdventureLabSyncStatus | null;
  finished: boolean;
} {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ["al-sync", jobId],
    queryFn: () => getAdventureLabSyncStatus(jobId as string),
    enabled: jobId !== null,
    refetchInterval: (q) => (hasEnded(q.state.data) ? false : 1500),
  });
  const finished = hasEnded(status.data);
  useEffect(() => {
    if (finished) void cachesChanged(queryClient);
  }, [finished, queryClient]);
  return { status: jobId === null ? null : (status.data ?? null), finished };
}

/** Failed counts too: part of the work may be done. */
const hasEnded = (status: AdventureLabSyncStatus | undefined): boolean =>
  status?.phase === "done" || status?.phase === "failed";
