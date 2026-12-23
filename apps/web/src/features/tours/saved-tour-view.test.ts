// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { tourCachesToSummaries } from "./saved-tour-view.js";

const snap = (id: number) => ({
  id,
  code: `GCFADE${id}`,
  type: "Traditional",
  name: `Fade ${id}`,
  location: { type: "Point" as const, coordinates: [0, 0] as [number, number] },
});

describe("tourCachesToSummaries", () => {
  // A found cache the search leaves out (hidden, or outside the circle) is
  // drawn from the tour; its popup offered "Mark as found" on a found cache.
  it("carries which of the tour's caches are found", () => {
    const out = tourCachesToSummaries([snap(1), snap(2)], [2]);
    expect(out.map((c) => [c.id, c.foundByMe])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it("has nothing found without finds (a shared tour)", () => {
    expect(tourCachesToSummaries([snap(1)])[0]!.foundByMe).toBe(false);
  });
});
