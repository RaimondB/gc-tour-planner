// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AccountStorage from "./account-storage.js";
import { fakeIndexedDb } from "./fake-indexed-db.js";
import type * as Store from "./saved-map-store.js";

let store: typeof Store;
let accounts: typeof AccountStorage;
let db: ReturnType<typeof fakeIndexedDb>;

/** The app opens: nothing in memory, and what was stored is still there. */
async function openApp(account: string | null = "ann"): Promise<void> {
  vi.resetModules();
  accounts = await import("./account-storage.js");
  store = await import("./saved-map-store.js");
  accounts.setCurrentAccount(account);
}

const info = (savedAt: string): Store.SavedMapInfo => ({
  savedAt,
  bytes: 3,
  area: { minLng: 5, minLat: 52, maxLng: 6, maxLat: 53 },
});
const tiles = (value: number): Store.MapTiles =>
  new Map([["14/1/2", new Uint8Array([value, 0, 0]).buffer]]);
const firstByte = (map: Store.MapTiles | null) =>
  map && new Uint8Array(map.get("14/1/2")!)[0];

beforeEach(async () => {
  db = fakeIndexedDb();
  vi.stubGlobal("indexedDB", db.factory);
  vi.stubGlobal("IDBKeyRange", db.keyRange);
  await openApp();
});
afterEach(() => vi.unstubAllGlobals());

describe("saved maps (FR-W9)", () => {
  it("are there when the app opens again", async () => {
    expect(await store.readMapInfo("a")).toBeNull();
    expect(await store.storeMap("ann", "a", info("1"), tiles(7))).toBe(
      "stored",
    );
    await openApp();
    expect(await store.readMapInfo("a")).toEqual(info("1"));
    expect(firstByte(await store.readMapTiles("a"))).toBe(7);
    expect(await store.toursWithMap("ann")).toEqual(["a"]);
  });

  it("saving again leaves one map, the new one", async () => {
    await store.storeMap("ann", "a", info("1"), tiles(7));
    await store.storeMap("ann", "a", info("2"), tiles(8));
    expect(db.keys()).toHaveLength(2);
    expect((await store.readMapInfo("a"))?.savedAt).toBe("2");
    expect(firstByte(await store.readMapTiles("a"))).toBe(8);
  });

  it("without room it says so, and the old map stays", async () => {
    await store.storeMap("ann", "a", info("1"), tiles(7));
    db.fillUp();
    expect(await store.storeMap("ann", "a", info("2"), tiles(8))).toBe("full");
    expect((await store.readMapInfo("a"))?.savedAt).toBe("1");
    expect(firstByte(await store.readMapTiles("a"))).toBe(7);
  });

  it("belong to an account: no one else reads them", async () => {
    await store.storeMap("ann", "a", info("1"), tiles(7));
    accounts.setCurrentAccount("ben");
    expect(await store.readMapInfo("a")).toBeNull();
    expect(await store.readMapTiles("a")).toBeNull();
    accounts.setCurrentAccount(null);
    expect(await store.readMapInfo("a")).toBeNull();
    expect(await store.toursWithMap("ben")).toEqual([]);
  });

  it("go one by one, per account, or all together", async () => {
    for (const [account, tour] of [
      ["ann", "a"],
      ["ann", "b"],
      ["annie", "a"],
      ["ben", "a"],
    ] as const)
      await store.storeMap(account, tour, info("1"), tiles(7));
    expect(await store.deleteMap("ann", "a")).toBe(true);
    expect(await store.toursWithMap("ann")).toEqual(["b"]);
    await store.deleteMapsOf("ann");
    expect(await store.toursWithMap("ann")).toEqual([]);
    expect(await store.toursWithMap("annie")).toEqual(["a"]);
    await store.deleteAllMaps();
    expect(db.keys()).toEqual([]);
  });

  it("a download that ends after its tour was deleted stores nothing", async () => {
    await store.storeMap("ann", "a", info("1"), tiles(7));
    await store.deleteMapOfDeletedTour("a");
    expect(await store.storeMap("ann", "a", info("2"), tiles(8))).toBe("gone");
    expect(db.keys()).toEqual([]);
  });

  it("without storage nothing is saved, and nothing breaks", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await openApp();
    expect(await store.storeMap("ann", "a", info("1"), tiles(7))).toBe(
      "failed",
    );
    expect(await store.readMapInfo("a")).toBeNull();
    expect(await store.toursWithMap("ann")).toEqual([]);
    await store.deleteAllMaps();
  });
});
