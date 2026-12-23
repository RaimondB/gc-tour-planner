// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type * as maplibregl from "maplibre-gl";
import type { CacheSummaryDTO } from "@gctp/shared/caches";
import type { PlanResult } from "@gctp/shared/tours";
import { MapContext } from "./MapContext.js";
import { TourLayer } from "./TourLayer.js";

interface FakeSource {
  data: GeoJSON.FeatureCollection;
  setData: (d: GeoJSON.FeatureCollection) => void;
}

/** Enough of a map to record sources and layers; 1 degree = `pxPerDegree`. */
function fakeMap(pxPerDegree: number) {
  const sources = new Map<string, FakeSource>();
  const layers = new Map<string, maplibregl.LayerSpecification>();
  const noop = () => undefined;
  const map = {
    style: {},
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, spec: { data: GeoJSON.FeatureCollection }) => {
      const src: FakeSource = {
        data: spec.data,
        setData: (d) => {
          src.data = d;
        },
      };
      sources.set(id, src);
    },
    getLayer: (id: string) => layers.get(id),
    addLayer: (spec: maplibregl.LayerSpecification) =>
      layers.set(spec.id, spec),
    removeLayer: (id: string) => layers.delete(id),
    fitBounds: noop,
    moveLayer: noop,
    setPaintProperty: noop,
    triggerRepaint: noop,
    hasImage: () => false,
    addImage: noop,
    on: noop,
    off: noop,
    getCanvas: () => document.createElement("canvas"),
    project: ([lng, lat]: [number, number]) => ({
      x: lng * pxPerDegree,
      y: lat * pxPerDegree,
    }),
    unproject: ([x, y]: [number, number]) => ({
      lng: x / pxPerDegree,
      lat: y / pxPerDegree,
    }),
  };
  return {
    map: map as unknown as maplibregl.Map,
    features: (id: string) => sources.get(id)?.data.features ?? [],
    paint: (id: string) =>
      layers.get(id)?.paint as Record<string, unknown> | undefined,
  };
}

/** Stops 1–3 lie side by side, 4 far away. */
const AT: Record<number, [number, number]> = {
  1: [0.001, 0],
  2: [0.002, 0],
  3: [0.003, 0],
  4: [1, 1],
};

const caches = Object.entries(AT).map(([id, coordinates]) => ({
  id: Number(id),
  code: `GCFADE${id}`,
  name: `Fade ${id}`,
  type: "Traditional",
  location: { type: "Point", coordinates },
  parkingPoints: [],
  requiresTool: false,
  stageSequence: null,
})) as unknown as CacheSummaryDTO[];

const result = {
  orderedCacheIds: [1, 2, 3, 4],
  droppedCacheIds: [],
  polyline: { type: "LineString", coordinates: Object.values(AT) },
  parking: { point: { type: "Point", coordinates: [2, 2] }, type: "x" },
  legs: [],
} as unknown as PlanResult;

/** The collapsed groups' `found`, and the single stops', by label / order. */
function draw(
  fake: ReturnType<typeof fakeMap>,
  found: number[],
  dead: number[] = [],
) {
  return (
    <MapContext.Provider value={{ map: fake.map, ready: true }}>
      <TourLayer
        result={result}
        caches={caches}
        foundCacheIds={new Set(found)}
        deadCacheIds={new Set(dead)}
      />
    </MapContext.Provider>
  );
}

const groupsOf = (fake: ReturnType<typeof fakeMap>) =>
  fake
    .features("gctp-tour-stops-collapsed")
    .map((f) => [f.properties?.label, f.properties?.found]);

afterEach(cleanup);

describe("TourLayer: groups of overlapping stops", () => {
  it("marks a group found only when every stop in it is found", () => {
    const fake = fakeMap(1000);
    const view = render(draw(fake, [1, 2, 3]));
    expect(groupsOf(fake)).toEqual([["1–3", 1]]);

    view.rerender(draw(fake, [1, 3]));
    expect(groupsOf(fake)).toEqual([["1–3", 0]]);

    view.rerender(draw(fake, []));
    expect(groupsOf(fake)).toEqual([["1–3", 0]]);
  });

  it("keeps a group with an archived cache that was never found as it is", () => {
    const fake = fakeMap(1000);
    render(draw(fake, [1, 2], [3]));
    expect(groupsOf(fake)).toEqual([["1–3", 0]]);
  });

  it("draws the same stops one by one when they don't overlap", () => {
    const fake = fakeMap(1_000_000);
    render(draw(fake, [1, 2, 3]));
    expect(groupsOf(fake)).toEqual([]);
    expect(
      fake
        .features("gctp-tour-stops")
        .map((f) => [f.properties?.order, f.properties?.found]),
    ).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 0],
    ]);
  });

  it("fades a found group's disc like a found stop, its shadow in proportion, not its label", () => {
    const fake = fakeMap(1000);
    render(draw(fake, [1, 2, 3]));
    const stop = fake.paint("gctp-tour-stops-circle")!["circle-opacity"];
    const disc = fake.paint("gctp-tour-stops-collapsed-circle")!;
    expect(disc["circle-opacity"]).toEqual(stop);
    expect(disc["circle-stroke-opacity"]).toEqual(stop);
    expect(
      fake.paint("gctp-tour-stops-collapsed-shadow")!["circle-opacity"],
    ).toEqual(["case", ["==", ["get", "found"], 1], 0.45 * 0.45, 0.45]);
    expect(
      fake.paint("gctp-tour-stops-collapsed-label")!["text-opacity"],
    ).toBeUndefined();
  });

  // White on a faded disc was as low as 1.9:1; an outline on found numbers
  // only. Transparent, not zero width, for the rest: a zero-width halo still
  // tints the edges of the glyphs.
  it("outlines the number of found stops and found groups alike, no others", () => {
    const fake = fakeMap(1000);
    render(draw(fake, [1, 2, 3]));
    const stop = fake.paint("gctp-tour-stops-label")!;
    const group = fake.paint("gctp-tour-stops-collapsed-label")!;
    expect(stop["text-halo-color"]).toEqual([
      "case",
      ["==", ["get", "found"], 1],
      expect.stringMatching(/^#[0-9a-f]{6}$/),
      "rgba(0, 0, 0, 0)",
    ]);
    expect(stop["text-halo-width"]).toBeGreaterThan(0);
    expect(group["text-halo-color"]).toEqual(stop["text-halo-color"]);
    expect(group["text-halo-width"]).toEqual(stop["text-halo-width"]);
  });
});
