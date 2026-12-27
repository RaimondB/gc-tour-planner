// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeIndexedDb } from "./fake-indexed-db.js";
import type * as WaitingFinds from "./waiting-finds-store.js";
import type { WalkSession } from "./walk-record.js";
import type * as WalkStore from "./walk-store.js";

let store: typeof WalkStore;
let finds: typeof WaitingFinds;

/** The app opens: nothing in memory, and what was stored is still there. */
async function openApp(): Promise<void> {
  vi.resetModules();
  store = await import("./walk-store.js");
  finds = await import("./waiting-finds-store.js");
}

const walk = (id: string, userId?: string) =>
  ({
    id,
    ...(userId ? { userId } : {}),
    startPoint: [5.45, 52.24],
    log: [{ cacheId: 7, outcome: "found", arrivedAt: null, at: "10:00" }],
  }) as unknown as WalkSession;
/** As older versions stored it: with its unsent finds. */
const oldWalk = (id: string, userId?: string, pendingFinds = [7]) =>
  ({ ...walk(id, userId), pendingFinds }) as WalkSession;

/** The finds that wait for `account`, as cache id → found. */
async function waiting(account: string): Promise<Record<number, boolean>> {
  const list = await finds.loadWaitingFinds(account);
  return Object.fromEntries([...list!].map(([id, f]) => [id, f.found]));
}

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
    await store.saveWalk({ ...walk("w1", "anna"), log: [] });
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
    expect(await store.claimWalk(walk("old"), "anna")).toEqual(
      walk("old", "anna"),
    );
    await openApp();
    expect(await store.loadWalk()).toEqual(walk("old", "anna"));
    expect(await store.loadUnownedWalk()).toBeNull();
  });
});

/**
 * Stores a record as an app that is already installed did. The names are
 * written out here on purpose: with another name in `walk-db.ts`, an update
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
  it("the walk in progress, with its unsent finds on the list (FR-W8)", async () => {
    await storedByInstalledApp(oldWalk("w1", "anna", [7, 8]), "active");
    expect(await store.loadWalk()).toEqual(walk("w1", "anna"));
    expect(await waiting("anna")).toEqual({ 7: true, 8: true });
    // Once: sent finds don't come back at the next start.
    await finds.removeWaitingFindsOf("anna");
    await openApp();
    expect(await store.loadWalk()).toEqual(walk("w1", "anna"));
    expect(await waiting("anna")).toEqual({});
  });

  it("the walk that was set aside, and its finds once its owner is known", async () => {
    await storedByInstalledApp(oldWalk("old"), "unowned");
    const old = await store.loadUnownedWalk();
    expect(old).toEqual(oldWalk("old"));
    expect(await waiting("anna")).toEqual({});
    expect(await store.claimWalk(old!, "anna")).toEqual(walk("old", "anna"));
    expect(await waiting("anna")).toEqual({ 7: true });
    expect(await store.loadWalk()).toEqual(walk("old", "anna"));
  });

  it("a find of an ended walk that still has to be sent", async () => {
    await storedByInstalledApp(true, ["find", "anna", 7]);
    expect(await waiting("anna")).toEqual({ 7: true });
  });
});

describe("closing the app halfway loses nothing: it is one write to", () => {
  it("move the finds of an old walk to the list", async () => {
    await storedByInstalledApp(oldWalk("w1", "anna", [7, 8]), "active");
    await db.closeAfterOneWrite(() => store.loadWalk());
    await openApp();
    expect(await waiting("anna")).toEqual({ 7: true, 8: true });
    await finds.removeWaitingFindsOf("anna");
    expect(await store.loadWalk()).toEqual(walk("w1", "anna"));
    expect(await waiting("anna")).toEqual({});
  });

  it("set aside a walk without an account", async () => {
    await store.saveWalk(walk("old"));
    await db.closeAfterOneWrite(() => store.loadWalk());
    // Not with `loadWalk`, which would set it aside again.
    expect(db.keys()).toHaveLength(1);
    await openApp();
    expect(await store.loadUnownedWalk()).toEqual(walk("old"));
  });

  it("make the walk that was set aside the active one, with its finds", async () => {
    await store.saveWalk(oldWalk("old"));
    await store.loadWalk();
    await db.closeAfterOneWrite(() => store.claimWalk(oldWalk("old"), "anna"));
    await openApp();
    expect(await waiting("anna")).toEqual({ 7: true });
    expect(await store.loadWalk()).toEqual(walk("old", "anna"));
    expect(await store.loadUnownedWalk()).toBeNull();
  });
});

type Handlers = Partial<
  Record<"onsuccess" | "onerror" | "onabort" | "oncomplete", () => void>
>;
/** A request that ends with a call to one of its handlers, if it is set. */
function answers(handler: "onsuccess" | "onerror", result?: unknown) {
  const req: { result: unknown } & Handlers = { result };
  queueMicrotask(() => req[handler]?.());
  return req;
}
const opensWith = (transaction: () => unknown) => ({
  open: () => answers("onsuccess", { transaction }),
});
const refuses = () => {
  throw new DOMException("refused", "InvalidStateError");
};
/** Its requests fail, so it is undone, as in a browser. */
function failingTransaction() {
  const tx: { objectStore: () => unknown } & Handlers = {
    objectStore: () => ({
      put: fails,
      get: fails,
      delete: fails,
      getAll: fails,
      getAllKeys: fails,
    }),
  };
  const fails = () => {
    queueMicrotask(() => tx.onabort?.());
    return {};
  };
  return tx;
}

describe("without a usable IndexedDB", () => {
  it.each([
    ["there is none", undefined],
    ["it refuses to open", { open: refuses }],
    ["opening it fails", { open: () => answers("onerror") }],
    ["it was closed by the browser", opensWith(refuses)],
    ["reading and writing fail", opensWith(failingTransaction)],
  ])("there is no walk, and nothing throws: %s", async (_, broken) => {
    vi.stubGlobal("indexedDB", broken);
    await openApp();
    await store.saveWalk(walk("w1", "anna"));
    expect(await store.claimWalk(walk("w1"), "anna")).toEqual(
      walk("w1", "anna"),
    );
    await store.clearWalk();
    expect(await store.loadWalk()).toBeNull();
    expect(await store.loadUnownedWalk()).toBeNull();
    // Told apart from "nothing waits": the app says that a tap wasn't saved.
    expect(await finds.storeFind("anna", 7, true)).toBe(false);
    expect(await finds.loadWaitingFinds("anna")).toBeNull();
    await finds.removeWaitingFindsOf("anna");
  });
});
