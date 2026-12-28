// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as maplibregl from "maplibre-gl";
import { captureMapSnapshot } from "./map-snapshot.js";

const IMAGE = new Blob(["image"]);

/** A map whose background is still on its way, or already there. */
function fakeMap(settled: boolean) {
  const handlers = new Map<string, Set<() => void>>();
  const map = {
    loaded: () => settled,
    areTilesLoaded: () => settled,
    isMoving: () => false,
    on: (event: string, cb: () => void) =>
      handlers.set(event, (handlers.get(event) ?? new Set()).add(cb)),
    off: (event: string, cb: () => void) => handlers.get(event)?.delete(cb),
    getCanvas: () => ({ toBlob: (cb: (b: Blob) => void) => cb(IMAGE) }),
  };
  return {
    map: map as unknown as maplibregl.Map,
    fire: (event: string) => handlers.get(event)?.forEach((cb) => cb()),
    listening: () => [...handlers.values()].some((s) => s.size > 0),
  };
}

describe("the small image of a tour", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("is taken at once from a map that has settled", async () => {
    expect(await captureMapSnapshot(fakeMap(true).map)).toBe(IMAGE);
  });

  it("waits for the background", async () => {
    const { map, fire, listening } = fakeMap(false);
    const image = captureMapSnapshot(map);
    await vi.advanceTimersByTimeAsync(3_000);
    fire("idle");
    expect(await image).toBe(IMAGE);
    expect(listening()).toBe(false);
  });

  it("isn't taken when the background stays away", async () => {
    const { map, listening } = fakeMap(false);
    const image = captureMapSnapshot(map);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await image).toBeNull();
    expect(listening()).toBe(false);
  });

  it("isn't taken when it is no longer wanted once the background is there", async () => {
    const { map, fire } = fakeMap(false);
    let wanted = true;
    const image = captureMapSnapshot(map, { onlyIf: () => wanted });
    wanted = false;
    fire("idle");
    expect(await image).toBeNull();
  });

  it("isn't taken when a part of the background fails", async () => {
    const { map, fire, listening } = fakeMap(false);
    const image = captureMapSnapshot(map);
    fire("error");
    fire("idle");
    expect(await image).toBeNull();
    expect(listening()).toBe(false);
  });
});
