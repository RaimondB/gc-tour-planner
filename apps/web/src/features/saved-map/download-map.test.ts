// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadMap, MapTooLargeError } from "./download-map.js";
import {
  covers,
  tilesOf,
  tourArea,
  withMargin,
  type MappedPlan,
} from "./map-area.js";

const plan = {
  polyline: {
    type: "LineString",
    coordinates: [
      [5.3, 52.2],
      [5.31, 52.21],
    ],
  },
  parking: { point: { type: "Point", coordinates: [5.29, 52.2] } },
  caches: [{ location: { type: "Point", coordinates: [5.3, 52.22] } }],
} as unknown as MappedPlan;

describe("the area of a tour's map", () => {
  const tour = tourArea(plan);

  it("holds the route, the parking and the caches, and 1 km around them", () => {
    expect(tour).toEqual({
      minLng: 5.29,
      minLat: 52.2,
      maxLng: 5.31,
      maxLat: 52.22,
    });
    const area = withMargin(tour);
    expect((tour.minLat - area.minLat) * 111.2).toBeCloseTo(1, 1);
    expect((area.maxLng - tour.maxLng) * 68.1).toBeCloseTo(1, 1);
    expect(covers(area, tour)).toBe(true);
  });

  it("doesn't cover a route that goes on outside it", () => {
    const area = withMargin(tour);
    expect(covers(area, { ...tour, maxLng: area.maxLng + 0.001 })).toBe(false);
  });

  it("the tiles are those of a map server, at every zoom", () => {
    // openstreetmap.org shows 52.2, 5.3 at zoom 14 on tile 8433/5397.
    const point = { minLng: 5.3, minLat: 52.2, maxLng: 5.3, maxLat: 52.2 };
    const tiles = tilesOf(point, 100)!;
    expect(tiles).toHaveLength(9);
    expect(tiles[0]).toBe("6/32/21");
    expect(tiles.at(-1)).toBe("14/8433/5397");
  });

  it("a tour of 10 km stays far within the limits", () => {
    const area = { minLng: 5.3, minLat: 52.2, maxLng: 5.476, maxLat: 52.308 };
    expect(tilesOf(area, 3_000)!.length).toBeLessThan(160);
  });
});

describe("downloading a map", () => {
  const area = withMargin(tourArea(plan));
  const count = tilesOf(area, 3_000)!.length;
  /** Answers a tile; without an answer it hangs until the request is stopped. */
  let tile: (n: number) => Response | null;
  let asked: string[];
  let open: number;
  let mostOpen: number;

  beforeEach(() => {
    asked = [];
    open = mostOpen = 0;
    tile = () => new Response(new Uint8Array(1_000));
    vi.stubGlobal("fetch", (url: string, { signal }: RequestInit) => {
      if (url.endsWith("/planet"))
        return Promise.resolve(
          Response.json({ tiles: ["https://map.test/v1/{z}/{x}/{y}.pbf"] }),
        );
      asked.push(url);
      open += 1;
      mostOpen = Math.max(mostOpen, open);
      const answer = tile(asked.length);
      return new Promise<Response>((resolve, reject) => {
        signal!.addEventListener("abort", () =>
          reject(signal!.reason as Error),
        );
        if (signal!.aborted) reject(signal!.reason as Error);
        if (answer)
          setTimeout(() => {
            open -= 1;
            resolve(answer);
          });
      });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const download = (
    signal = new AbortController().signal,
    onProgress: (part: number) => void = () => {},
  ) => downloadMap(area, signal, onProgress);

  it("gets every tile once, four at a time, and says how far it is", async () => {
    const parts: number[] = [];
    const { tiles, bytes } = await download(undefined, (p) => parts.push(p));
    expect(tiles.size).toBe(count);
    expect(new Set(asked).size).toBe(count);
    expect(asked).toHaveLength(count);
    expect(asked[0]).toMatch(/^https:\/\/map\.test\/v1\/6\/\d+\/\d+\.pbf$/);
    expect(bytes).toBe(count * 1_000);
    expect(mostOpen).toBe(4);
    expect(parts).toHaveLength(count);
    expect(parts.at(-1)).toBe(1);
  });

  it("a tile the server doesn't have is empty", async () => {
    tile = (n) =>
      n === 2
        ? new Response(null, { status: 404 })
        : new Response(new Uint8Array(10));
    const { tiles } = await download();
    expect([...tiles.values()].filter((t) => t.byteLength === 0)).toHaveLength(
      1,
    );
  });

  it("a server without any tile is a failure, not an empty map", async () => {
    tile = () => new Response(null, { status: 404 });
    await expect(download()).rejects.toThrow("empty");
  });

  it("one failed tile ends it, and the other requests too", async () => {
    tile = (n) =>
      n === 5
        ? new Response("", { status: 500 })
        : new Response(new Uint8Array(10));
    await expect(download()).rejects.toThrow("500");
    const until = asked.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).toHaveLength(until);
    expect(until).toBeLessThan(count);
  });

  it("gives up when a weak signal lets nothing through any more", async () => {
    vi.useFakeTimers();
    tile = (n) => (n > 6 ? null : new Response(new Uint8Array(10)));
    const result = expect(download()).rejects.toThrow("silent");
    await vi.advanceTimersByTimeAsync(19_000);
    expect(asked.length).toBeGreaterThan(6);
    await vi.advanceTimersByTimeAsync(2_000);
    await result;
  });

  it("stops at once when it is cancelled", async () => {
    const user = new AbortController();
    tile = () => null;
    const result = expect(download(user.signal)).rejects.toBeDefined();
    await vi.waitFor(() => expect(asked).toHaveLength(4));
    user.abort();
    await result;
  });

  it("more than 3,000 tiles: nothing is asked", async () => {
    const wide = { minLng: 4, minLat: 51, maxLng: 7, maxLat: 53 };
    await expect(
      downloadMap(wide, new AbortController().signal, () => {}),
    ).rejects.toBeInstanceOf(MapTooLargeError);
    expect(asked).toEqual([]);
  });

  it("stops at 50 MB", async () => {
    const large = new Uint8Array(8_000_000);
    tile = () => new Response(large);
    await expect(download()).rejects.toBeInstanceOf(MapTooLargeError);
    expect(asked.length).toBeLessThan(12);
  });
});
