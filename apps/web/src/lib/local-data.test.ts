// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import type { SavedTourDetail } from "@gctp/shared/tours";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WalkSession } from "../features/walk/walk-session.js";
import type * as WalkStore from "../features/walk/walk-store.js";
import type * as AccountEpoch from "./account-epoch.js";
import type * as AccountStorage from "./account-storage.js";
import { fakeCacheStorage } from "./fake-cache-storage.js";
import { fakeIndexedDb } from "./fake-indexed-db.js";
import type * as LocalData from "./local-data.js";
import type * as TourCache from "./tour-cache.js";

/** Stored data belongs to the signed-in account (FR-P6, FR-P15). */

let fake: ReturnType<typeof fakeCacheStorage>;
let localData: typeof LocalData;
let epoch: typeof AccountEpoch;
let walks: typeof WalkStore;
let accounts: typeof AccountStorage;
let tours: typeof TourCache;

beforeEach(async () => {
  localStorage.clear();
  fake = fakeCacheStorage();
  vi.stubGlobal("caches", fake.storage);
  const { factory, keyRange } = fakeIndexedDb();
  vi.stubGlobal("indexedDB", factory);
  vi.stubGlobal("IDBKeyRange", keyRange);
  // A page that opens: nothing in memory from the test before.
  vi.resetModules();
  localData = await import("./local-data.js");
  epoch = await import("./account-epoch.js");
  walks = await import("../features/walk/walk-store.js");
  accounts = await import("./account-storage.js");
  tours = await import("./tour-cache.js");
});
afterEach(() => vi.unstubAllGlobals());

const share = async (id: string, account: string | null) =>
  (await caches.open("shared-files")).put(
    `/_shared/${id}/0/a.gpx`,
    new Response("", {
      headers: {
        "X-Gctp-Shared-At": "1000",
        ...(account === null ? {} : { "X-Gctp-Account": account }),
      },
    }),
  );
/** Shared files: id → the account they are for. */
const shared = () =>
  Object.fromEntries(
    [...(fake.stores.get("shared-files") ?? [])].map(([url, res]) => [
      new URL(url).pathname.split("/")[2],
      res.headers.get("X-Gctp-Account"),
    ]),
  );

/** Every use of Cache Storage waits until `goOn`. */
function slowStorage(): { goOn: () => void } {
  let goOn!: () => void;
  const ready = new Promise<void>((resolve) => (goOn = resolve));
  const { open, match, delete: remove } = fake.storage;
  vi.stubGlobal("caches", {
    open: (name: string) => ready.then(() => open(name)),
    match: (...args: Parameters<typeof match>) =>
      ready.then(() => match(...args)),
    delete: (name: string) => ready.then(() => remove(name)),
  });
  return { goOn };
}

describe("removing the data of one account", () => {
  it.each([
    ["the walk is its own", "ben", null],
    ["the walk is the other account's", "anna", "anna"],
    ["there is no walk", null, null],
  ])(
    "takes all of it and leaves another account's, when %s",
    async (_, walker, left) => {
      for (const [account, cacheId] of [
        ["anna", 1],
        ["ben", 2],
      ] as const) {
        localStorage.setItem(`gctp:account:${account}:viewport`, "{}");
        await share(`of-${account}`, account);
        accounts.setCurrentAccount(account);
        await tours.cacheTourDetail({ id: "tour" } as SavedTourDetail);
        await walks.clearWalk({ userId: account, cacheIds: [cacheId] });
      }
      if (walker) await walks.saveWalk({ userId: walker } as WalkSession);

      await localData.removeAccountData("ben");

      expect(Object.keys(localStorage)).toEqual(["gctp:account:anna:viewport"]);
      expect(shared()).toEqual({ "of-anna": "anna" });
      expect(await tours.readCachedTourDetail("tour")).toBeNull();
      accounts.setCurrentAccount("anna");
      expect(await tours.readCachedTourDetail("tour")).toEqual({ id: "tour" });
      expect(await walks.loadUnsentFinds("ben")).toEqual([]);
      expect(await walks.loadUnsentFinds("anna")).toEqual([1]);
      expect((await walks.loadWalk())?.userId ?? null).toBe(left);
    },
  );
});

describe("clearing the copies of an account that ends", () => {
  const store = async (name: string) =>
    (await fake.storage.open(name)).put("/x", new Response("x"));

  it("takes the stored answers and a waiting download, not the shared files", async () => {
    for (const name of [
      "auth-me",
      "saved-tours",
      "gpx-downloads",
      "shared-files",
    ])
      await store(name);
    await localData.clearAccountCopies();
    expect([...fake.stores.keys()].sort()).toEqual([
      "account-epoch",
      "shared-files",
    ]);
  });

  it("leaves what the next account stored when it is late", async () => {
    const { goOn } = slowStorage();
    const clearing = localData.clearAccountCopies();
    // The next account is there, and has its tours, before the storage answers.
    epoch.startAccountEpoch();
    await store("saved-tours");
    goOn();
    await clearing;
    expect(fake.stores.has("saved-tours")).toBe(true);
  });

  it("without room for a new mark, an answer on its way still isn't stored", async () => {
    await localData.tellServiceWorker("anna");
    const state = {};
    const plugin = epoch.dropAnswersOfOlderEpoch;
    await plugin.handlerWillStart({ state });
    vi.stubGlobal("caches", {
      ...fake.storage,
      open: async (name: string) => ({
        ...(await fake.storage.open(name)),
        put: () => Promise.reject(new DOMException("", "QuotaExceededError")),
      }),
    });
    await localData.clearAccountCopies();
    const response = new Response("Anna's");
    expect(await plugin.cacheWillUpdate({ state, response })).toBeNull();
  });
});

describe("files shared in an older version, without an account", () => {
  it("go to the last signed-in user", async () => {
    await share("a", null);
    await localData.labelStoredData("anna");
    expect(shared()).toEqual({ a: "anna" });
  });

  it("don't when the account changes before the storage answers", async () => {
    await share("a", null);
    const { goOn } = slowStorage();
    const labelling = localData.labelStoredData("anna");
    epoch.startAccountEpoch();
    goOn();
    await labelling;
    expect(shared()).toEqual({ a: null });
  });
});
