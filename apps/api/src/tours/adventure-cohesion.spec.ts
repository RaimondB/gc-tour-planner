// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  largestConnectedComponent,
  linkedGroups,
  linkedOnFoot,
} from "./adventure-cohesion.js";

describe("linkedOnFoot", () => {
  const meters = [
    [0, 1000, null],
    [1500, 0, 1001],
    [null, null, 0],
  ];
  const linked = linkedOnFoot([7, 8, 9], (i, j) => meters[i]?.[j], 1000);

  it("takes the shorter of the two ways, up to and including the limit", () => {
    expect(linked(7, 8)).toBe(true);
    expect(linked(8, 7)).toBe(true);
    expect(linked(8, 9)).toBe(false);
  });

  it("doesn't link without a route, or an id it knows nothing about", () => {
    expect(linked(7, 9)).toBe(false);
    expect(linked(7, 999)).toBe(false);
  });
});

describe("linkedGroups", () => {
  it("puts caches that link step by step in one group", () => {
    // 1-2-3 in a row, 4-5, and 6 alone.
    const pairs = new Set(["1-2", "2-3", "4-5"]);
    const linked = (a: number, b: number) =>
      pairs.has(`${Math.min(a, b)}-${Math.max(a, b)}`);
    expect(
      linkedGroups([3, 5, 1, 6, 4, 2], linked).map((g) => [...g].sort()),
    ).toEqual([[1, 2, 3], [4, 5], [6]]);
  });
});

describe("largestConnectedComponent", () => {
  // ids-indexed meters matrix from an undirected edge map; unlisted pairs null.
  const mtx = (
    ids: number[],
    edges: Record<string, number>,
  ): (number | null)[][] =>
    ids.map((a) =>
      ids.map((b) => {
        if (a === b) return 0;
        return edges[`${a}-${b}`] ?? edges[`${b}-${a}`] ?? null;
      }),
    );

  it("keeps the larger of two components split by a >maxLink gap", () => {
    // {1,2,3} chained ≤1000; {4,5} chained ≤1000; the only 3↔4 link is 5000.
    const ids = [1, 2, 3, 4, 5];
    const edges = { "1-2": 400, "2-3": 400, "4-5": 400, "3-4": 5000 };
    const out = largestConnectedComponent(ids, mtx(ids, edges), 1000);
    expect(out.keptIds).toEqual([1, 2, 3]);
    expect(out.droppedIds).toEqual([4, 5]);
  });

  it("splits on null (unrouteable) legs too", () => {
    const ids = [1, 2, 3];
    // 3 is unrouteable to everyone (all null); 1↔2 connected.
    const out = largestConnectedComponent(ids, mtx(ids, { "1-2": 300 }), 1500);
    expect(out.keptIds).toEqual([1, 2]);
    expect(out.droppedIds).toEqual([3]);
  });

  it("keeps everything when the set is one component", () => {
    const ids = [1, 2, 3];
    const edges = { "1-2": 300, "2-3": 300 };
    const out = largestConnectedComponent(ids, mtx(ids, edges), 1000);
    expect(out.keptIds).toEqual([1, 2, 3]);
    expect(out.droppedIds).toEqual([]);
  });

  it("breaks ties on the lowest member id", () => {
    // Two equal-size components {1,2} and {3,4}; keep the one with id 1.
    const ids = [1, 2, 3, 4];
    const edges = { "1-2": 300, "3-4": 300 };
    const out = largestConnectedComponent(ids, mtx(ids, edges), 1000);
    expect(out.keptIds).toEqual([1, 2]);
    expect(out.droppedIds).toEqual([3, 4]);
  });
});
