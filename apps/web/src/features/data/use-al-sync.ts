// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback } from "react";
import { useMutation } from "@tanstack/react-query";
import type { AdventureLabSyncStatus } from "@gctp/shared/adventure-labs";
import { syncAdventureLabs } from "../../lib/api.js";
import { useAlJob } from "./use-al-job.js";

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
 * progress, and closing the panel or leaving the map doesn't lose it.
 */
export function useAlSync(): AlSync {
  const { running, status, follow } = useAlJob("sync");
  const startMutation = useMutation({
    mutationFn: (area: AreaCircle) =>
      syncAdventureLabs({
        center: area.center,
        radiusM: Math.min(50_000, Math.max(1, Math.round(area.radiusM))),
      }),
    onSuccess: (res) => follow(res.jobId),
  });

  const { mutate } = startMutation;
  const start = useCallback(
    (area: AreaCircle) => {
      follow(null);
      mutate(area);
    },
    [follow, mutate],
  );

  return {
    start,
    running: startMutation.isPending || running,
    status,
    startError: startMutation.isError
      ? startMutation.error instanceof Error
        ? startMutation.error.message
        : "Couldn't start the update."
      : null,
  };
}
