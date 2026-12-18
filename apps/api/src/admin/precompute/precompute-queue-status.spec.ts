// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { Admin } from "@gctp/shared";
import { toQueueStatus } from "./precompute-queue-status.js";

const progress = {
  phase: "routing",
  cachesInScope: 5600,
  originsDone: 1200,
  originsTotal: 2900,
  pairsDone: 43_000,
  pairsTotal: 104_000,
};

describe("toQueueStatus", () => {
  it("maps running jobs with their progress and sums the queued caches", () => {
    const status = toQueueStatus(
      { active: 1, waiting: 2, delayed: 1, failed: 3 },
      [
        {
          id: "41",
          data: { newCacheIds: [1, 2, 3], reason: "upload" },
          processedOn: Date.UTC(2026, 11, 18, 19, 14, 58),
          progress,
        },
      ],
      [
        { data: { newCacheIds: [4, 5] } },
        { data: { newCacheIds: [6] } },
        { data: { newCacheIds: [7, 8, 9, 10] } },
      ],
    );
    expect(Admin.PrecomputeQueueStatus.parse(status)).toEqual({
      active: 1,
      waiting: 2,
      delayed: 1,
      failed: 3,
      queuedCaches: 7,
      running: [
        {
          jobId: "41",
          reason: "upload",
          cacheCount: 3,
          startedAt: "2026-12-18T19:14:58.000Z",
          progress,
        },
      ],
    });
  });

  it("reports no progress for a job that hasn't reported any, or an old numeric one", () => {
    const status = toQueueStatus(
      { active: 2 },
      [
        {
          id: "1",
          data: { newCacheIds: [1], reason: "retrigger-stale" },
          progress: 0,
        },
        {
          id: "2",
          data: { newCacheIds: [2], reason: "upload" },
          progress: { phase: "bogus" },
        },
      ],
      [],
    );
    expect(status.running.map((r) => r.progress)).toEqual([null, null]);
    expect(status.running[0]!.startedAt).toBeNull();
    expect(status).toMatchObject({
      waiting: 0,
      delayed: 0,
      failed: 0,
      queuedCaches: 0,
    });
  });
});
