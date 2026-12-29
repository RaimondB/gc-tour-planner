// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { describe, expect, it } from "vitest";
import type * as maplibregl from "maplibre-gl";
import { drawChanges } from "./draw-changes.js";

const point = (id: number, found = 0, lng = id) => ({
  type: "Feature" as const,
  id,
  geometry: { type: "Point" as const, coordinates: [lng, 52] },
  properties: { code: `GC${id}`, found },
});
const TEN = Array.from({ length: 10 }, (_, i) => point(i + 1));

/** A map that notes what a source is sent. */
function fakeMap() {
  const sources = new Map<string, object>();
  const sent: unknown[] = [];
  const source = () => ({
    setData: (d: GeoJSON.FeatureCollection) =>
      sent.push({ all: d.features.length }),
    updateData: (d: unknown) => sent.push(d),
  });
  const map = {
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, { data }: { data: GeoJSON.FeatureCollection }) => {
      sent.push({ all: data.features.length });
      sources.set(id, source());
    },
  };
  return {
    draw: (points: ReturnType<typeof point>[]) => {
      sent.length = 0;
      drawChanges(map as unknown as maplibregl.Map, "caches", points);
      return [...sent];
    },
    /** As when the map gets another style. */
    forget: () => sources.clear(),
    /**
     * As after a lost graphics context: MapLibre makes the sources again, with
     * the points they had then.
     */
    restore: () => {
      for (const id of sources.keys()) sources.set(id, source());
    },
  };
}

describe("drawChanges", () => {
  it("draws all at first, and then only what differs", () => {
    const { draw } = fakeMap();
    expect(draw(TEN)).toEqual([{ all: 10 }]);
    // New objects with the same content, as after loading again.
    expect(draw(TEN.map((p) => point(p.id)))).toEqual([]);

    const found = TEN.map((p) => (p.id === 3 ? point(3, 1) : p));
    expect(draw(found)).toEqual([
      {
        remove: [],
        update: [
          { id: 3, addOrUpdateProperties: [{ key: "found", value: 1 }] },
        ],
      },
    ]);
    expect(draw(found)).toEqual([]);
  });

  it("takes one away and moves one", () => {
    const { draw } = fakeMap();
    draw(TEN);
    const moved = point(2, 0, 77);
    expect(draw([moved, ...TEN.slice(2)])).toEqual([
      {
        remove: [1],
        update: [
          { id: 2, newGeometry: moved.geometry, addOrUpdateProperties: [] },
        ],
      },
    ]);
  });

  it("sends all when most of it is different", () => {
    const { draw } = fakeMap();
    draw(TEN);
    expect(draw(TEN.map((p) => point(p.id + 100)))).toEqual([{ all: 10 }]);
    expect(draw([])).toEqual([{ all: 0 }]);
  });

  it("draws all in a source that MapLibre made again, which has older points", () => {
    const { draw, restore } = fakeMap();
    draw(TEN);
    restore();
    const found = TEN.map((p) => (p.id === 3 ? point(3, 1) : p));
    expect(draw(found)).toEqual([{ all: 10 }]);
    expect(draw(found)).toEqual([]);
  });

  it("sends all when one is added or the order differs: the last is drawn on top", () => {
    const { draw } = fakeMap();
    const without3 = TEN.filter((p) => p.id !== 3);
    draw(without3);
    expect(draw(TEN)).toEqual([{ all: 10 }]);
    expect(draw([...without3, TEN[2]!])).toEqual([{ all: 10 }]);
  });

  it("draws all again in a new source", () => {
    const { draw, forget } = fakeMap();
    draw(TEN);
    forget();
    expect(draw(TEN)).toEqual([{ all: 10 }]);
  });
});
