// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { chooseLoopCaches, type LoopCache } from "./choose-loop-caches.js";

/** A cache `east` and `north` steps (about 10 m) from [5, 52]. */
const cache = (
  id: number,
  east: number,
  north = 0,
  adventureId: string | null = null,
): LoopCache => ({
  id,
  adventureId,
  location: { coordinates: [5 + east / 7000, 52 + north / 11000] },
});

const ids = (caches: readonly LoopCache[]) => caches.map((c) => c.id);

describe("chooseLoopCaches", () => {
  it("takes the caches nearest the centre, in the order asked", () => {
    const row = [4, -4, 1, -1, 3, -3, 0].map((east, i) => cache(i + 1, east));
    expect(chooseLoopCaches(row, [], 3)).toEqual({
      chosenIds: [3, 4, 7],
      leftOutIds: [1, 2, 5, 6],
    });
  });

  it("takes them all when they just fit", () => {
    const row = Array.from({ length: 50 }, (_, i) => cache(i + 1, i));
    expect(chooseLoopCaches(row, [], 50)).toEqual({
      chosenIds: ids(row),
      leftOutIds: [],
    });
    // One more, left of the middle: the right end is now the farthest.
    expect(chooseLoopCaches([...row, cache(51, 20)], [], 50)).toMatchObject({
      leftOutIds: [50],
    });
  });

  it("takes the lowest id of caches at the same distance, in any order", () => {
    const square = [
      cache(9, 2, 0),
      cache(3, -2, 0),
      cache(7, 2, 0),
      cache(5, -2, 0),
    ];
    for (const asked of [square, [...square].reverse()])
      expect(chooseLoopCaches(asked, [], 2).chosenIds.sort()).toEqual([3, 5]);
  });

  it("counts a cache that is asked for twice once", () => {
    const row = [cache(1, 0), cache(1, 0), cache(2, 1), cache(3, 5)];
    expect(chooseLoopCaches(row, [], 2)).toEqual({
      chosenIds: [1, 2],
      leftOutIds: [3],
    });
  });

  it("takes an Adventure Lab whole, as near as its nearest stage", () => {
    const lab = [cache(10, 0, 0, "lab"), cache(11, 9, 0, "lab")];
    const ordinary = [cache(1, 1), cache(2, -1), cache(3, -9)];
    expect(chooseLoopCaches([...ordinary, ...lab], lab, 3)).toEqual({
      chosenIds: [1, 10, 11],
      leftOutIds: [2, 3],
    });
  });

  it("passes over an Adventure Lab that doesn't fit, for a cache farther out", () => {
    const lab = [cache(10, 0, 1, "lab"), cache(11, 0, -1, "lab")];
    const ordinary = [cache(1, 0), cache(2, 5), cache(3, -5)];
    expect(chooseLoopCaches([...ordinary, ...lab], lab, 2)).toEqual({
      chosenIds: [1, 2],
      leftOutIds: [3, 10, 11],
    });
  });

  it("keeps room for the stages that weren't asked for", () => {
    // 48 caches and one stage of a lab of three: 51 with the lab whole.
    const ordinary = Array.from({ length: 48 }, (_, i) =>
      cache(i + 1, (i % 2 ? 1 : -1) * (i + 2)),
    );
    const lab = [100, 101, 102].map((id) => cache(id, 0, 0, "lab"));
    const { chosenIds, leftOutIds } = chooseLoopCaches(
      [...ordinary, lab[0]!],
      lab,
      50,
    );
    expect(chosenIds).toHaveLength(48);
    expect(chosenIds).toContain(100);
    expect(leftOutIds).toEqual([48]);
  });

  it("chooses the same again when the missing stages are asked for too", () => {
    const ordinary = Array.from({ length: 12 }, (_, i) => cache(i + 1, i));
    const lab = [cache(20, 9, 0, "lab"), cache(21, 60, 0, "lab")];
    const first = chooseLoopCaches([...ordinary, lab[0]!], lab, 6);
    const again = chooseLoopCaches([...lab, ...ordinary], lab, 6);
    expect(first.chosenIds).toContain(20);
    expect([...again.chosenIds].sort()).toEqual(
      [...first.chosenIds, 21].sort(),
    );
  });

  it("chooses stage by stage without the stages of the labs", () => {
    const lab = [cache(10, 0, 0, "lab"), cache(11, 9, 0, "lab")];
    const ordinary = [cache(1, 1), cache(2, -1), cache(3, -9)];
    expect(chooseLoopCaches([...ordinary, ...lab], [], 3)).toEqual({
      chosenIds: [1, 2, 10],
      leftOutIds: [3, 11],
    });
  });

  it("chooses nothing when everything is one lab that is too large", () => {
    const lab = Array.from({ length: 4 }, (_, i) => cache(i + 1, i, 0, "lab"));
    expect(chooseLoopCaches(lab, lab, 3).chosenIds).toEqual([]);
  });
});
