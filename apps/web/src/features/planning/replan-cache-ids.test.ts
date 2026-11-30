// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { PlanResult } from "@gctp/shared/tours";
import { replanCacheIds } from "./replan-cache-ids.js";

const plan = (ordered: number[], dropped: number[]): PlanResult =>
  ({
    orderedCacheIds: ordered,
    droppedCacheIds: dropped,
  }) as unknown as PlanResult;

describe("replanCacheIds", () => {
  // Regression: with no live cluster (opened saved tour, or after a reload)
  // the Replan button vanished. The plan's own candidate set — routed plus
  // dropped — is what a replan with new settings must start from, so caches
  // cut by a too-tight budget can come back.
  it("returns the routed caches plus the dropped ones", () => {
    expect(replanCacheIds(plan([20996, 11035], [20994, 21007]))).toEqual([
      20996, 11035, 20994, 21007,
    ]);
  });

  it("de-duplicates ids present in both lists", () => {
    expect(replanCacheIds(plan([1, 2], [2, 3]))).toEqual([1, 2, 3]);
  });
});
