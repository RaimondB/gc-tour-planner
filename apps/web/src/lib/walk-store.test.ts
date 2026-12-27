// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeIndexedDb } from "./fake-indexed-db.js";
import type { WalkSession } from "./walk-record.js";
import type * as WalkStore from "./walk-store.js";

let store: typeof WalkStore;

/** The app opens: nothing in memory, and what was stored is still there. */
async function openApp(): Promise<void> {
  vi.resetModules();
  store = await import("./walk-store.js");
}

const walk = (id: string, userId?: string) =>
  ({
    id,
    ...(userId ? { userId } : {}),
    startPoint: [5.45, 52.24],
    log: [{ cacheId: 7, outcome: "found", arrivedAt: null, at: "10:00" }],
    pendingFinds: [7],
  }) as unknown as WalkSession;

let db: ReturnType<typeof fakeIndexedDb>;
beforeEach(async () => {
  db = fakeIndexedDb();
  vi.stubGlobal("indexedDB", db.factory);
  vi.stubGlobal("IDBKeyRange", db.keyRange);
  await openApp();
});
afterEach(() => vi.unstubAllGlobals());

describe("the stored walk (FR-T18)", () => {
  it("is as it was last saved when the app opens again", async () => {
    expect(await store.loadWalk()).toBeNull();
    await store.saveWalk({ ...walk("w1", "anna"), pendingFinds: [] });
    await store.saveWalk(walk("w1", "anna"));
    await openApp();
    expect(await store.loadWalk()).toEqual(walk("w1", "anna"));
    expect(await store.loadUnownedWalk()).toBeNull();
  });

  it("without an account is set aside: not returned, and safe from a new walk", async () => {
    await store.saveWalk(walk("old"));
    expect(await store.loadWalk()).toBeNull();
    await store.saveWalk(walk("new", "ben"));
    await openApp();
    expect(await store.loadWalk()).toEqual(walk("new", "ben"));
    await store.clearWalk();
    expect(await store.loadWalk()).toBeNull();
    expect(await store.loadUnownedWalk()).toEqual(walk("old"));
  });

  it("that was set aside is the active one once its owner is known", async () => {
    await store.saveWalk(walk("old"));
    await store.loadWalk();
    await store.claimWalk(walk("old", "anna"));
    await openApp();
    expect(await store.loadWalk()).toEqual(walk("old", "anna"));
    expect(await store.loadUnownedWalk()).toBeNull();
  });
});

/**
 * Stores a record as an app that is already installed did. The names are
 * written out here on purpose: with another name in `walk-store.ts`, an update
 * of the app would lose what is stored on people's phones.
 */
async function storedByInstalledApp(value: unknown, key: IDBValidKey) {
  await new Promise<void>((resolve, reject) => {
    const open = db.factory.open("gctp-walk", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("session");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const put = open.result
        .transaction("session", "readwrite")
        .objectStore("session")
        .put(value, key);
      put.onsuccess = () => resolve();
      put.onerror = () => reject(put.error);
    };
  });
}

describe("after an update of the app, it still finds", () => {
  it("the walk in progress", async () => {
    await storedByInstalledApp(walk("w1", "anna"), "active");
    expect(await store.loadWalk()).toEqual(walk("w1", "anna"));
  });

  it("the walk that was set aside", async () => {
    await storedByInstalledApp(walk("old"), "unowned");
    expect(await store.loadUnownedWalk()).toEqual(walk("old"));
  });

  it("a find that still has to be sent", async () => {
    await storedByInstalledApp(true, ["find", "anna", 7]);
    expect(await store.loadUnsentFinds("anna")).toEqual([7]);
  });
});

describe("finds of an ended walk that still have to be sent (FR-W6)", () => {
  it("stay for the account that made them, and the walk goes", async () => {
    await store.saveWalk(walk("w1", "anna"));
    await store.clearWalk({ userId: "anna", cacheIds: [12, 7] });
    await openApp();
    expect(await store.loadWalk()).toBeNull();
    expect(await store.loadUnsentFinds("anna")).toEqual([7, 12]);
    // A next walk without any doesn't touch them.
    await store.saveWalk(walk("w2", "anna"));
    await store.clearWalk();
    expect(await store.loadUnsentFinds("anna")).toEqual([7, 12]);
  });

  it("are only given for their own account, also when its id starts like another", async () => {
    await store.clearWalk({ userId: "anna", cacheIds: [1] });
    await store.clearWalk({ userId: "anna2", cacheIds: [2] });
    await store.clearWalk({ userId: "ben", cacheIds: [3] });
    await store.saveWalk(walk("w1", "anna"));
    expect(await store.loadUnsentFinds("ann")).toEqual([]);
    expect(await store.loadUnsentFinds("anna")).toEqual([1]);
    expect(await store.loadUnsentFinds("anna2")).toEqual([2]);
    expect(await store.loadUnsentFinds("ben")).toEqual([3]);
  });

  it("go one by one, and only for that account", async () => {
    await store.clearWalk({ userId: "anna", cacheIds: [7, 8] });
    await store.clearWalk({ userId: "ben", cacheIds: [7] });
    await store.removeUnsentFind("anna", 7);
    expect(await store.loadUnsentFinds("anna")).toEqual([8]);
    expect(await store.loadUnsentFinds("ben")).toEqual([7]);
  });
});

describe("closing the app halfway loses nothing: it is one write to", () => {
  it("end a walk and keep its finds", async () => {
    await store.saveWalk(walk("w1", "anna"));
    await db.closeAfterOneWrite(() =>
      store.clearWalk({ userId: "anna", cacheIds: [7, 8] }),
    );
    await openApp();
    expect(await store.loadWalk()).toBeNull();
    expect(await store.loadUnsentFinds("anna")).toEqual([7, 8]);
  });

  it("set aside a walk without an account", async () => {
    await store.saveWalk(walk("old"));
    await db.closeAfterOneWrite(() => store.loadWalk());
    // Not with `loadWalk`, which would set it aside again.
    expect(db.keys()).toHaveLength(1);
    await openApp();
    expect(await store.loadUnownedWalk()).toEqual(walk("old"));
  });

  it("make the walk that was set aside the active one", async () => {
    await store.saveWalk(walk("old"));
    await store.loadWalk();
    await db.closeAfterOneWrite(() => store.claimWalk(walk("old", "anna")));
    await openApp();
    expect(await store.loadWalk()).toEqual(walk("old", "anna"));
    expect(await store.loadUnownedWalk()).toBeNull();
  });
});

/** A request that ends with a call to one of its handlers, if it is set. */
function answers(handler: "onsuccess" | "onerror", result?: unknown) {
  const req: { result: unknown } & Partial<Record<typeof handler, () => void>> =
    { result };
  queueMicrotask(() => req[handler]?.());
  return req;
}
const opensWith = (transaction: () => unknown) => ({
  open: () => answers("onsuccess", { transaction }),
});
const refuses = () => {
  throw new DOMException("refused", "InvalidStateError");
};
const fails = () => answers("onerror");

describe("without a usable IndexedDB", () => {
  it.each([
    ["there is none", undefined],
    ["it refuses to open", { open: refuses }],
    ["opening it fails", { open: fails }],
    ["it was closed by the browser", opensWith(refuses)],
    [
      "reading and writing fail",
      opensWith(() => ({
        objectStore: () => ({
          put: fails,
          get: fails,
          delete: fails,
          getAllKeys: fails,
        }),
      })),
    ],
  ])(
    "there is no walk and no find, and nothing throws: %s",
    async (_, broken) => {
      vi.stubGlobal("indexedDB", broken);
      await openApp();
      await store.saveWalk(walk("w1", "anna"));
      await store.claimWalk(walk("w1", "anna"));
      await store.clearWalk({ userId: "anna", cacheIds: [7] });
      await store.removeUnsentFind("anna", 7);
      expect(await store.loadWalk()).toBeNull();
      expect(await store.loadUnownedWalk()).toBeNull();
      expect(await store.loadUnsentFinds("anna")).toEqual([]);
    },
  );
});
