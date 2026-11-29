// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type * as maplibregl from "maplibre-gl";
import { footprintTourToOpen } from "./SavedToursLayer.js";

/** A map where `layers` exist and `hitLayers` have a feature under the point. */
function fakeMap(layers: string[], hitLayers: string[]) {
  return {
    getLayer: (id: string) => (layers.includes(id) ? { id } : undefined),
    queryRenderedFeatures: (
      _p: unknown,
      opts?: { layers?: string[] },
    ): unknown[] =>
      (opts?.layers ?? []).filter((l) => hitLayers.includes(l)).map(() => ({})),
  } as unknown as Pick<maplibregl.Map, "getLayer" | "queryRenderedFeatures">;
}

const click = {
  point: { x: 10, y: 10 } as maplibregl.Point,
  features: [{ properties: { id: "tour-1" } }],
};

describe("footprintTourToOpen", () => {
  it("opens the footprint's tour when nothing else is under the tap", () => {
    expect(footprintTourToOpen(fakeMap(["gctp-caches-hit"], []), click)).toBe(
      "tour-1",
    );
  });

  // Regression: tapping a skipped cache of a replanned saved tour also hit that
  // tour's footprint, re-opening it and wiping the replan ("flips back").
  it("ignores the footprint when the tap lands on a cache", () => {
    const map = fakeMap(["gctp-caches-hit"], ["gctp-caches-hit"]);
    expect(footprintTourToOpen(map, click)).toBeNull();
  });

  it("ignores the footprint when the tap lands on a skipped-cache marker", () => {
    const map = fakeMap(
      ["gctp-tour-dropped-circle"],
      ["gctp-tour-dropped-circle"],
    );
    expect(footprintTourToOpen(map, click)).toBeNull();
  });

  it("returns null when the feature carries no id", () => {
    expect(
      footprintTourToOpen(fakeMap([], []), { ...click, features: [] }),
    ).toBeNull();
  });
});
