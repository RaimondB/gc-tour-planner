// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { SavedTourFootprint } from "@gctp/shared/tours";
import { skippedBySavedTour, toursByCacheId } from "./saved-tour-footprints.js";

const line = {
  type: "LineString" as const,
  coordinates: [
    [5.6, 52.0],
    [5.61, 52.01],
  ] as [number, number][],
};
const tour = (
  id: string,
  name: string,
  cacheIds: number[],
  walkCount = 0,
): SavedTourFootprint => ({
  id,
  name,
  geometry: line,
  cacheIds,
  walkCount,
});

describe("saved-tour footprints", () => {
  const ede = tour("00000000-0000-4000-8000-000000000001", "Ede", [1, 2, 3]);
  const bos = tour("00000000-0000-4000-8000-000000000002", "Bos", [3, 4]);

  it("maps each cache to the saved tours it is in", () => {
    const m = toursByCacheId([ede, bos]);
    expect(m.get(1)).toEqual([{ id: ede.id, name: "Ede" }]);
    expect(m.get(3)?.map((t) => t.name)).toEqual(["Ede", "Bos"]);
    expect(m.has(9)).toBe(false);
  });

  it("counts the skipped caches of a search per tour, each cache once", () => {
    const r = skippedBySavedTour([1, 2, 3, 4, 9, 1], [ede, bos]);
    expect(r.total).toBe(4);
    expect(r.tours).toEqual([
      { id: ede.id, name: "Ede", count: 3 },
      { id: bos.id, name: "Bos", count: 1 },
    ]);
  });

  it("is empty without saved tours", () => {
    expect(skippedBySavedTour([1, 2], [])).toEqual({ total: 0, tours: [] });
  });
});
