// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountChangedError,
  deletedAccounts,
  dropAnswersOfOlderEpoch as plugin,
  keepAnswersPerAccount as perAccount,
  markStoredAnswer,
  noteDeletedAccount,
  removeDeletedNote,
  startAccountEpoch,
  STORED_HEADER,
} from "./account-epoch.js";
import { listTours, setUnauthorizedHandler } from "./api.js";
import { fakeCacheStorage } from "./fake-cache-storage.js";
import { clearAccountCopies, tellServiceWorker } from "./local-data.js";

let fake: ReturnType<typeof fakeCacheStorage>;
beforeEach(() => {
  fake = fakeCacheStorage();
  vi.stubGlobal("caches", fake.storage);
});
afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthorizedHandler(null);
});

describe("an API answer after the account changed", () => {
  function pendingFetch() {
    let answer!: (res: Response) => void;
    vi.stubGlobal("fetch", () => new Promise((resolve) => (answer = resolve)));
    return (res: Response) => answer(res);
  }

  it("is dropped", async () => {
    const answer = pendingFetch();
    const tours = listTours();
    startAccountEpoch();
    answer(new Response("[]"));
    await expect(tours).rejects.toBeInstanceOf(AccountChangedError);
  });

  it("doesn't end the new session when it is a 401", async () => {
    const ended = vi.fn();
    setUnauthorizedHandler(ended);
    const answer = pendingFetch();
    const tours = listTours();
    startAccountEpoch();
    answer(new Response("{}", { status: 401 }));
    await expect(tours).rejects.toBeInstanceOf(AccountChangedError);
    expect(ended).not.toHaveBeenCalled();
  });
});

const URL_ = "https://app.test/api/tours";
interface During {
  beforeAnswer?: () => Promise<void>;
  whileStoring?: () => Promise<void>;
}

/** Handle a request like the service worker, with `during` in between. */
async function store(answer: string, during: During = {}): Promise<void> {
  const request = new Request(URL_);
  const state = {};
  const own = {};
  await plugin.handlerWillStart({ state });
  await perAccount.handlerWillStart({ state: own });
  await during.beforeAnswer?.();
  let response = await plugin.cacheWillUpdate({
    state,
    response: new Response(answer),
  });
  if (response)
    response = await perAccount.cacheWillUpdate({ state: own, response });
  if (!response) return;
  const key = new Request(
    await perAccount.cacheKeyWillBeUsed({ state: own, request }),
  );
  await during.whileStoring?.();
  await (await caches.open("saved-tours")).put(key, response);
  await plugin.cacheDidUpdate({
    state,
    request: key,
    cacheName: "saved-tours",
  });
}

describe("an answer from the service worker's store", () => {
  it("is marked, and otherwise the same", async () => {
    const res = await markStoredAnswer.cachedResponseWillBeUsed({
      cachedResponse: Response.json({ id: "a-1" }),
    });
    expect(res!.headers.has(STORED_HEADER)).toBe(true);
    expect(res!.headers.get("Content-Type")).toBe("application/json");
    expect(await res!.json()).toEqual({ id: "a-1" });
    expect(await markStoredAnswer.cachedResponseWillBeUsed({})).toBeNull();
  });
});

describe("the service worker's note of a deleted account", () => {
  const answered = async (status: number, account?: string) => {
    const response = new Response(null, { status });
    const request = new Request(URL_, {
      method: "POST",
      headers: account ? { "X-Gctp-Account": account } : {},
    });
    expect(
      await noteDeletedAccount.fetchDidSucceed({ request, response }),
    ).toBe(response);
    return deletedAccounts();
  };

  it("is made only when the server says it is done", async () => {
    for (const status of [200, 202, 400, 401, 403, 404, 500])
      expect(await answered(status, "a-1")).toEqual([]);
    expect(await answered(204)).toEqual([]);
    expect(await answered(204, "a-1")).toEqual(["a-1"]);
    await removeDeletedNote("a-1");
    expect(await deletedAccounts()).toEqual([]);
  });
});

/** What the service worker finds when there is no answer from the server. */
async function offline(): Promise<string | undefined> {
  const state = {};
  await perAccount.handlerWillStart({ state });
  const key = await perAccount.cacheKeyWillBeUsed({
    state,
    request: new Request(URL_),
  });
  return (await (await caches.open("saved-tours")).match(key))?.text();
}

const stored = () => fake.stores.get("saved-tours")?.size ?? 0;
/** What the page does when the account changes. */
async function change(to: string | null): Promise<void> {
  await clearAccountCopies();
  await tellServiceWorker(to);
}

describe("the service worker's stored answers", () => {
  it("are found by their own account only", async () => {
    await tellServiceWorker("anna");
    await store("Anna's");
    expect(await offline()).toBe("Anna's");
    // Even without the clearing that comes with a change.
    await tellServiceWorker("ben");
    expect(await offline()).toBeUndefined();
    await store("Ben's");
    expect(await offline()).toBe("Ben's");
    await tellServiceWorker("anna");
    expect(await offline()).toBe("Anna's");
  });

  it("are neither stored nor served without an account", async () => {
    await store("nobody's");
    await tellServiceWorker(null);
    await store("nobody's");
    expect(stored()).toBe(0);
    expect(await offline()).toBeUndefined();
  });

  it("are cleared at a change", async () => {
    await tellServiceWorker("anna");
    await store("Anna's");
    await change(null);
    expect(stored()).toBe(0);
  });

  it("don't get a slow answer that arrives after another account signed in", async () => {
    await tellServiceWorker("anna");
    await store("Anna's", { beforeAnswer: () => change("ben") });
    expect(stored()).toBe(0);
  });

  it("nor one that arrives after the same person signed in again", async () => {
    await tellServiceWorker("anna");
    await store("Anna's", { beforeAnswer: () => change("anna") });
    expect(stored()).toBe(0);
  });

  it("nor one that arrives when the mark is gone", async () => {
    await tellServiceWorker("anna");
    await store("Anna's", {
      beforeAnswer: async () => void (await caches.delete("account-epoch")),
    });
    expect(stored()).toBe(0);
  });

  it("are cleared when there is no room for a new mark", async () => {
    await tellServiceWorker("anna");
    await store("Anna's");
    const open = caches.open.bind(caches);
    vi.stubGlobal("caches", {
      ...fake.storage,
      open: async (name: string) => ({
        ...(await open(name)),
        put: async () => {
          throw new DOMException("full", "QuotaExceededError");
        },
      }),
    });
    await change("ben");
    expect(stored()).toBe(0);
    expect(fake.stores.has("account-epoch")).toBe(false);
  });

  it("lose an answer stored right during a change", async () => {
    await tellServiceWorker("anna");
    await store("Anna's", { whileStoring: () => change("ben") });
    expect(stored()).toBe(0);
  });

  it("keep their mark on a page load of the same account", async () => {
    await tellServiceWorker("anna");
    await store("Anna's", { beforeAnswer: () => tellServiceWorker("anna") });
    expect(stored()).toBe(1);
  });

  it("use nothing from outside their own functions", async () => {
    // Workbox copies them into the service worker as text.
    for (const [name, fn] of [
      ...Object.entries(plugin),
      ...Object.entries(perAccount),
    ]) {
      const alone = new Function("caches", `return (${fn.toString()})`)(
        caches,
      ) as (a: object) => Promise<unknown>;
      const state = { epoch: "" };
      const args = {
        state,
        response: new Response(),
        request: new Request("https://app.test/x"),
        cacheName: "saved-tours",
      };
      await expect(alone(args), name).resolves.not.toThrow();
    }
  });
});
