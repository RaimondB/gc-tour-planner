// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { PrecomputeQueueStatus } from "@gctp/shared/admin";
import { PrecomputeQueue, remainingMs } from "./PrecomputeQueue.js";

afterEach(cleanup);

const START = Date.UTC(2026, 11, 18, 19, 0, 0);

function queue(
  over: Partial<PrecomputeQueueStatus> = {},
): PrecomputeQueueStatus {
  return {
    active: 1,
    waiting: 10,
    delayed: 0,
    failed: 0,
    queuedCaches: 500,
    running: [
      {
        jobId: "41",
        reason: "upload",
        cacheCount: 50,
        startedAt: new Date(START).toISOString(),
        progress: {
          phase: "routing",
          cachesInScope: 5600,
          originsDone: 1000,
          originsTotal: 4000,
          pairsDone: 36_000,
          pairsTotal: 144_000,
        },
      },
    ],
    ...over,
  };
}

describe("remainingMs", () => {
  it("extrapolates from the pace so far", () => {
    // A quarter done after 10 min → 30 min left.
    expect(remainingMs(queue().running[0]!, START + 10 * 60_000)).toBe(
      30 * 60_000,
    );
  });

  it("is unknown before the first chunk finishes", () => {
    const job = queue().running[0]!;
    expect(
      remainingMs(
        { ...job, progress: { ...job.progress!, originsDone: 0 } },
        START + 60_000,
      ),
    ).toBeNull();
  });
});

describe("PrecomputeQueue", () => {
  it("shows the running job's progress, time left and what is queued", () => {
    render(<PrecomputeQueue queue={queue()} now={START + 10 * 60_000} />);
    expect(screen.getByText(/1,000 of 4,000 caches routed/)).toBeTruthy();
    expect(screen.getByText(/~30 min left/)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("value")).toBe("1000");
    expect(screen.getByText(/10 jobs waiting \(500 caches\)/)).toBeTruthy();
  });

  // A quarter is done, so three times the time so far is left.
  it.each([
    [10, "~30 min left"],
    [21.5, "~1 h 5 min left"], // 64.5 min: rounded up
    [30, "~1 h 30 min left"],
    [40, "~2 h left"],
  ])("after %d minutes says %s", (minutes, text) => {
    render(<PrecomputeQueue queue={queue()} now={START + minutes * 60_000} />);
    expect(screen.getByText(/caches routed/).textContent).toMatch(
      new RegExp(` · ${text}$`),
    );
  });

  it("says so when the queue is idle", () => {
    render(
      <PrecomputeQueue
        queue={queue({ active: 0, waiting: 0, queuedCaches: 0, running: [] })}
        now={START}
      />,
    );
    expect(screen.getByText(/No precompute jobs running/)).toBeTruthy();
  });
});
