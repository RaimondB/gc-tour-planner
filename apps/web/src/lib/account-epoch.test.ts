// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountChangedError,
  dropAnswersOfOlderEpoch as plugin,
  startAccountEpoch,
} from "./account-epoch.js";
import { listTours, setUnauthorizedHandler } from "./api.js";
import { fakeCacheStorage } from "./fake-cache-storage.js";
import { clearAccountCopies } from "./local-data.js";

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

/** Store an answer like the service worker does, with `during` in between. */
async function store(during: {
  beforeAnswer?: () => Promise<void>;
  whileStoring?: () => Promise<void>;
}): Promise<void> {
  const request = new Request("https://app.test/api/tours");
  const state = {};
  await plugin.handlerWillStart({ state });
  await during.beforeAnswer?.();
  const response = await plugin.cacheWillUpdate({
    state,
    response: new Response("[]"),
  });
  if (!response) return;
  await during.whileStoring?.();
  await (await caches.open("saved-tours")).put(request, response);
  await plugin.cacheDidUpdate({ state, request, cacheName: "saved-tours" });
}

const stored = () => fake.stores.get("saved-tours")?.size ?? 0;

describe("the service worker's stored answers", () => {
  it("are kept while the account stays the same", async () => {
    await store({});
    expect(stored()).toBe(1);
    await clearAccountCopies();
    expect(stored()).toBe(0);
    await store({});
    expect(stored()).toBe(1);
  });

  it("don't get an answer that arrives after a change", async () => {
    await store({ beforeAnswer: clearAccountCopies });
    expect(stored()).toBe(0);
  });

  it("are cleared when there is no room for a new mark", async () => {
    await clearAccountCopies();
    await store({});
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
    await clearAccountCopies();
    expect(stored()).toBe(0);
    expect(fake.stores.has("account-epoch")).toBe(false);
  });

  it("lose an answer stored right during a change", async () => {
    await store({ whileStoring: clearAccountCopies });
    expect(stored()).toBe(0);
  });

  it("use nothing from outside their own functions", async () => {
    // Workbox copies them into the service worker as text.
    for (const [name, fn] of Object.entries(plugin)) {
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
