// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { missingPlanCacheIds } from "./missing-plan-cache-ids.js";

describe("missingPlanCacheIds", () => {
  it("lists stops and skipped caches the map doesn't have, sorted and deduped", () => {
    expect(
      missingPlanCacheIds(
        { orderedCacheIds: [5, 1, 9], droppedCacheIds: [7, 9] },
        new Set([1]),
      ),
    ).toEqual([5, 7, 9]);
  });

  it("is empty without a plan or when every cache is known", () => {
    expect(missingPlanCacheIds(null, new Set())).toEqual([]);
    expect(
      missingPlanCacheIds(
        { orderedCacheIds: [1, 2], droppedCacheIds: [] },
        new Set([1, 2]),
      ),
    ).toEqual([]);
  });
});
