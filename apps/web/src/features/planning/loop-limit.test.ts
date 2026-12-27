// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { DropReason } from "@gctp/shared/tours";
import {
  addedLabsText,
  leftOutOverLimit,
  noRoomForLabs,
  overLimitNote,
  planClusterLabel,
  planSetLabel,
} from "./loop-limit.js";

describe("the most caches a tour holds (FR-T3)", () => {
  it("says on the button that not all of a larger cluster is planned", () => {
    expect(planClusterLabel(1, 64)).toBe("Plan cluster #1 (up to 50 caches)");
    expect(planClusterLabel(2, 50)).toBe("Plan cluster #2 (50 caches)");
    expect(planSetLabel(64)).toBe("Plan this set (up to 50 caches)");
    expect(planSetLabel(50)).toBe("Plan this set (50)");
  });

  it("explains which caches are planned", () => {
    expect(overLimitNote(64, "cluster")).toBe(
      "64 caches. A tour holds up to 50, so the ones nearest the centre are planned. Draw an area to choose yourself.",
    );
    expect(overLimitNote(64, "set")).toBe(
      "64 caches. A tour holds up to 50, so the ones nearest the centre are planned.",
    );
    expect(overLimitNote(51, "set")).not.toBeNull();
    expect(overLimitNote(50, "cluster")).toBeNull();
  });

  it("has no room for labs from 50 caches on", () => {
    expect(noRoomForLabs(49)).toBeNull();
    for (const count of [50, 64])
      expect(noRoomForLabs(count)).toBe(
        "No room for Adventure Labs: a tour holds up to 50 caches.",
      );
  });

  it("tells labs that didn't fit from labs that don't connect", () => {
    expect(addedLabsText({ added: 0, skipped: 0, skippedOverLimit: 0 })).toBe(
      "No nearby labs added.",
    );
    expect(addedLabsText({ added: 1, skipped: 1, skippedOverLimit: 0 })).toBe(
      "Added 1 stage. 1 nearby adventure didn't connect to this cluster.",
    );
    expect(addedLabsText({ added: 5, skipped: 3, skippedOverLimit: 2 })).toBe(
      "Added 5 stages. 1 nearby adventure didn't connect to this cluster. 2 nearby adventures didn't fit: a tour holds up to 50 caches.",
    );
  });

  it("counts the caches a plan left out, and only those over the limit", () => {
    const plan = (...reasons: DropReason[]) => ({
      droppedCaches: reasons.map((reason, i) => ({ id: i + 1, reason })),
    });
    expect(
      leftOutOverLimit(plan("candidate-cap", "budget", "candidate-cap")),
    ).toBe(
      "2 caches left out, because a tour holds up to 50. Select a gray ✕ marker for details.",
    );
    expect(leftOutOverLimit(plan("candidate-cap"))).toBe(
      "1 cache left out, because a tour holds up to 50. Select a gray ✕ marker for details.",
    );
    expect(leftOutOverLimit(plan("budget", "found"))).toBeNull();
  });
});
