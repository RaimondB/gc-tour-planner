// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Admin } from "@gctp/shared";

/** The few BullMQ job fields the dashboard reads. */
export interface QueueJobLike {
  id?: string;
  data?: { newCacheIds?: readonly number[]; reason?: string };
  processedOn?: number;
  progress?: unknown;
}

/**
 * Walking-precompute queue → the admin dashboard's view of it: counts, each
 * running job with the progress it last reported, and how many caches are
 * still queued behind it.
 */
export function toQueueStatus(
  counts: Partial<Record<"active" | "waiting" | "delayed" | "failed", number>>,
  active: readonly QueueJobLike[],
  queued: readonly QueueJobLike[],
): Admin.PrecomputeQueueStatus {
  return {
    active: counts.active ?? 0,
    waiting: counts.waiting ?? 0,
    delayed: counts.delayed ?? 0,
    failed: counts.failed ?? 0,
    queuedCaches: queued.reduce(
      (n, j) => n + (j.data?.newCacheIds?.length ?? 0),
      0,
    ),
    running: active.map((j) => {
      const parsed = Admin.WalkingPrecomputeProgress.safeParse(j.progress);
      return {
        jobId: j.id ?? "",
        reason: j.data?.reason ?? "",
        cacheCount: j.data?.newCacheIds?.length ?? 0,
        startedAt: j.processedOn ? new Date(j.processedOn).toISOString() : null,
        progress: parsed.success ? parsed.data : null,
      };
    }),
  };
}
