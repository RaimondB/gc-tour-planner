// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type * as maplibregl from "maplibre-gl";
import { MapContext } from "../map/MapContext.js";
import layers from "./saved-map-layers.json";
import { loadSavedTile, SavedMapLayer } from "./SavedMapLayer.js";

const connection = vi.hoisted(() => ({ online: false }));
const saved = vi.hoisted(() => ({
  info: null as unknown,
  tiles: null as Map<string, ArrayBuffer> | null,
}));
vi.mock("maplibre-gl", () => ({ addProtocol: vi.fn() }));
vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => connection.online,
}));
vi.mock("./SavedMapProvider.js", () => ({
  useSavedMap: () => ({ info: saved.info }),
}));
vi.mock("../../lib/saved-map-store.js", () => ({
  readMapTiles: () => Promise.resolve(saved.tiles),
}));

/** A map with a background of its own and a tour on it. */
function fakeMap() {
  let order = ["background", "roads", "gctp-tour-line", "gctp-tour-stops"];
  const sources = new Set<string>();
  const sprites = new Set<string>();
  const waiting: (() => void)[] = [];
  const map = {
    style: {} as object | null,
    getLayer: (id: string) => order.includes(id) || undefined,
    getLayersOrder: () => order,
    addLayer: ({ id }: { id: string }, before?: string) => {
      if (order.includes(id)) throw new Error(`Twice: ${id}`);
      const at = before ? order.indexOf(before) : order.length;
      order = order.toSpliced(at, 0, id);
    },
    removeLayer: (id: string) => {
      order = order.filter((l) => l !== id);
    },
    getSource: (id: string) => sources.has(id) || undefined,
    addSource: (id: string) => void sources.add(id),
    removeSource: (id: string) => void sources.delete(id),
    getSprite: () => [...sprites].map((id) => ({ id })),
    addSprite: (id: string) => void sprites.add(id),
    removeSprite: (id: string) => void sprites.delete(id),
    once: (_event: "style.load", then: () => void) => void waiting.push(then),
  };
  return {
    map,
    order: () => order,
    loseContext: () => {
      map.style = null;
    },
    /** MapLibre brings the style back as it was, with everything in it. */
    restoreContext: () => {
      map.style = {};
      for (const then of waiting.splice(0)) then();
    },
  };
}

let fake: ReturnType<typeof fakeMap>;
const view = (ready = true) => (
  <MapContext.Provider
    value={{ map: fake.map as unknown as maplibregl.Map, ready }}
  >
    <SavedMapLayer tourId="a" />
  </MapContext.Provider>
);
const settle = () => act(async () => void (await Promise.resolve()));
const tile = async (name: string) =>
  (await loadSavedTile(
    { url: `gctp-saved-map://${name}` } as maplibregl.RequestParameters,
    new AbortController(),
  )) as { data: ArrayBuffer };

beforeEach(() => {
  fake = fakeMap();
  connection.online = false;
  saved.info = { savedAt: "1", bytes: 1, area: {} };
  saved.tiles = new Map([["14/1/2", new Uint8Array([1, 2]).buffer]]);
});
afterEach(cleanup);

describe("the saved map as background (FR-W9)", () => {
  it("offline it lies over the usual background, under the tour", async () => {
    render(view());
    await settle();
    expect(fake.order()).toEqual([
      "background",
      "roads",
      ...layers.map((l) => l.id),
      "gctp-tour-line",
      "gctp-tour-stops",
    ]);
  });

  it("online there is nothing of it, also after having been offline", async () => {
    const before = fake.order();
    const { rerender } = render(view());
    await settle();
    connection.online = true;
    rerender(view());
    await settle();
    expect(fake.order()).toEqual(before);
    expect(fake.map.getSprite()).toEqual([]);
    expect((await tile("14/1/2")).data.byteLength).toBe(0);
  });

  it("without a saved map the usual background stays", async () => {
    saved.info = null;
    const before = fake.order();
    render(view());
    await settle();
    expect(fake.order()).toEqual(before);
  });

  it("comes back after a lost WebGL context, with or without its layers", async () => {
    const { rerender } = render(view());
    await settle();
    const shown = fake.order();
    fake.loseContext();
    rerender(view(false));
    await settle();
    fake.restoreContext();
    rerender(view());
    await settle();
    expect(fake.order()).toEqual(shown);
  });

  it.each(["back online", "with the tour closed"])(
    "is gone when the graphics come back %s",
    async (how) => {
      const before = fake.order();
      const { rerender } = render(view());
      await settle();
      fake.loseContext();
      rerender(view(false));
      connection.online = how === "back online";
      const now = (ready: boolean) => (connection.online ? view(ready) : <></>);
      rerender(now(false));
      await settle();
      fake.restoreContext();
      rerender(now(true));
      await settle();
      expect(fake.order()).toEqual(before);
      expect(fake.map.getSprite()).toEqual([]);
    },
  );

  it("gives a tile more than once, and an empty one outside the area", async () => {
    render(view());
    await settle();
    const first = await tile("14/1/2");
    expect(new Uint8Array(first.data)).toEqual(new Uint8Array([1, 2]));
    structuredClone(first.data, { transfer: [first.data] });
    expect((await tile("14/1/2")).data.byteLength).toBe(2);
    expect((await tile("14/9/9")).data.byteLength).toBe(0);
  });
});

describe("the layers of the saved map", () => {
  it("start with a background that covers the one below", () => {
    expect(layers[0]).toMatchObject({
      type: "background",
      paint: { "background-color": expect.stringMatching(/^#[0-9a-f]{6}$/) },
    });
  });

  it("show the footpaths as soon as the map has them, at zoom 13", () => {
    // The first view of a walk of a few kilometres is just below 14.
    expect(
      layers.find((l) => l.id === "saved-map-road_path_pedestrian"),
    ).toMatchObject({ minzoom: 13 });
  });

  it("have names and a source of their own", () => {
    for (const layer of layers) {
      expect(layer.id).toMatch(/^saved-map-/);
      if ("source" in layer) expect(layer.source).toBe("saved-map");
    }
  });

  it("use only our own symbols, and those exist", () => {
    const icons = layers.flatMap((l) => [
      (l.layout as Record<string, unknown> | undefined)?.["icon-image"],
      (l.paint as Record<string, unknown> | undefined)?.["fill-pattern"],
    ]);
    const names = icons.flatMap((icon) =>
      typeof icon === "string"
        ? [icon]
        : (JSON.stringify(icon ?? "").match(/ofm:[a-z0-9_]+/g) ?? []),
    );
    for (const size of ["", "@2x"]) {
      const known = JSON.parse(
        readFileSync(`public/map-symbols/ofm-1/ofm${size}.json`, "utf8"),
      ) as object;
      for (const name of names) {
        expect(name).toMatch(/^ofm:/);
        expect(known).toHaveProperty([name.slice("ofm:".length)]);
      }
    }
    expect(names.length).toBeGreaterThan(5);
  });
});
