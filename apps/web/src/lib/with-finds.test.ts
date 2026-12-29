// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { describe, expect, it } from "vitest";
import { withFinds } from "./with-finds.js";

const caches = [
  { id: 1, foundByMe: false },
  { id: 2, foundByMe: true },
  { id: 3, foundByMe: false },
];

describe("finds laid over a list of caches (FR-W8)", () => {
  it("replaces only the caches that differ", () => {
    const finds = new Map([
      [1, true],
      [2, false],
      [9, true],
    ]);
    const shown = withFinds(caches, finds)!;
    expect(shown.map((c) => c.foundByMe)).toEqual([true, false, false]);
    expect(shown[2]).toBe(caches[2]);
    expect(caches[0]!.foundByMe).toBe(false);
  });

  it("is the list itself when nothing differs", () => {
    expect(withFinds(caches, new Map())).toBe(caches);
    expect(withFinds(caches, new Map([[2, true]]))).toBe(caches);
    expect(withFinds(undefined, new Map([[2, true]]))).toBeUndefined();
  });
});
