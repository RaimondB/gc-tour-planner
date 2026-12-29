// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeIndexedDb } from "../../lib/fake-indexed-db.js";
import type * as Store from "../../lib/waiting-finds-store.js";
import type { FindList as FindListType } from "./find-list.js";

/** The list of finds with its real store, and a fake server (FR-W8). */

/** What happened, in order: requests, stored tours, refreshes. */
let events: string[];
const server = {
  /** Whose session it is. */
  live: "anna" as string | null,
  found: new Set<number>(),
  /** Runs before an answer; throws for a failure. */
  before: async (_cacheId: number): Promise<void> => {},
};
class ApiError extends Error {
  constructor(readonly status: number) {
    super(String(status));
  }
}
async function send(cacheId: number, found: boolean, signal: AbortSignal) {
  events.push(`${found ? "mark" : "unmark"} ${cacheId}`);
  await Promise.race([
    server.before(cacheId),
    new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason)),
    ),
  ]);
  if (found) server.found.add(cacheId);
  else server.found.delete(cacheId);
}
vi.mock("../../lib/api.js", () => ({
  ApiError,
  fetchLiveUserId: async () => server.live,
  markCacheFound: (id: number, s: AbortSignal) => send(id, true, s),
  unmarkCacheFound: (id: number, s: AbortSignal) => send(id, false, s),
}));
vi.mock("../../lib/tour-cache.js", () => ({
  storeFindsInTours: async (account: string, finds: Map<number, boolean>) => {
    const waiting = await store.loadWaitingFinds(account);
    // Nothing that was stored may be lost when the app is closed right here.
    for (const id of finds.keys())
      if (canStore && waiting && !waiting.has(id))
        throw new Error("removed too early");
    events.push(`tours ${[...finds.keys()].join(",")}`);
  },
}));

let FindList: typeof FindListType;
let store: typeof Store;
/** The device has room for the finds. */
let canStore: boolean;
/** Whether the lists come back, and when. */
let refresh: () => Promise<boolean>;
const closers: (() => void)[] = [];

/** One browser tab with the app. */
function openTab(account: string | null = "anna", online = true) {
  const list = new FindList((_, someGone) => {
    events.push(someGone ? "refresh, one gone" : "refresh");
    return refresh();
  });
  closers.push(list.open());
  list.update(account, online);
  const view = () => {
    const { shown, notSent, notSaved } = list.getState();
    return {
      shown: Object.fromEntries(shown),
      notSent: [...notSent],
      notSaved: [...notSaved],
    };
  };
  return { list, view };
}
const NOTHING = { shown: {}, notSent: [], notSaved: [] };

/** Until nothing happens any more. Messages between tabs take a turn each. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r));
}
async function waiting(account = "anna") {
  return [...((await store.loadWaitingFinds(account)) ?? new Map()).keys()];
}

/** As Web Locks: one holder at a time, the others wait in line. */
function fakeLocks() {
  let last = Promise.resolve();
  return {
    request: (_: string, _options: object, work: () => Promise<void>) =>
      (last = last.then(work, work)),
  };
}

async function openBrowser(indexedDb: unknown): Promise<void> {
  vi.stubGlobal("indexedDB", indexedDb);
  vi.resetModules();
  store = await import("../../lib/waiting-finds-store.js");
  ({ FindList } = await import("./find-list.js"));
}

beforeEach(async () => {
  events = [];
  server.live = "anna";
  server.found = new Set();
  server.before = async () => {};
  refresh = async () => true;
  canStore = true;
  const db = fakeIndexedDb();
  vi.stubGlobal("IDBKeyRange", db.keyRange);
  vi.stubGlobal("navigator", { locks: fakeLocks() });
  await openBrowser(db.factory);
});
afterEach(() => {
  for (const close of closers.splice(0)) close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a tap without a connection", () => {
  it("shows at once, waits, and is sent by itself once online", async () => {
    const { list, view } = openTab("anna", false);
    void list.mark(3, true);
    // Before anything was stored.
    expect(view()).toEqual({ shown: { 3: true }, notSent: [3], notSaved: [] });
    await settle();
    expect(events).toEqual([]);
    list.update("anna", true);
    await settle();
    expect(events).toEqual(["mark 3", "tours 3", "refresh"]);
    expect(view()).toEqual(NOTHING);
    expect(await waiting()).toEqual([]);
  });

  it("stays shown when the list was being read from just before the tap", async () => {
    const { list, view } = openTab("anna", false);
    await settle();
    const seen: object[] = [];
    list.subscribe(() => seen.push(view().shown));
    void list.reload();
    await list.mark(3, true);
    await settle();
    expect(seen).toEqual([{ 3: true }]);
  });

  it("is still there after closing the app, and is sent once with two tabs open", async () => {
    await openTab("anna", false).list.mark(3, true);
    const one = openTab("anna", false);
    const two = openTab("anna", false);
    await settle();
    expect(one.view().shown).toEqual({ 3: true });
    one.list.update("anna", true);
    two.list.update("anna", true);
    await settle();
    expect(events.filter((e) => e === "mark 3")).toHaveLength(1);
    expect(one.view()).toEqual(NOTHING);
    expect(two.view()).toEqual(NOTHING);
    // Each tab has lists of its own to refresh.
    expect(events.filter((e) => e === "refresh")).toHaveLength(2);
  });

  it("shows in the other tabs too", async () => {
    const one = openTab("anna", false);
    const two = openTab("anna", false);
    await one.list.mark(3, true);
    await settle();
    expect(two.view()).toEqual(one.view());
    await two.list.mark(3, false);
    await settle();
    expect(one.view()).toEqual(NOTHING);
  });

  it("undone before it was sent: nothing is sent", async () => {
    const { list, view } = openTab("anna", false);
    await list.mark(3, true);
    await list.mark(3, false);
    expect(view()).toEqual(NOTHING);
    list.update("anna", true);
    await settle();
    expect(events).toEqual([]);
  });

  it("an older find can't be unmarked: it may be an official one", async () => {
    const { list, view } = openTab("anna", false);
    await list.mark(3, false);
    expect(view()).toEqual(NOTHING);
    expect(await waiting()).toEqual([]);
  });

  it("several finds: the lists are refreshed once, after the last", async () => {
    const { list } = openTab("anna", false);
    for (const id of [3, 1, 2]) {
      await list.mark(id, true);
      await new Promise((r) => setTimeout(r, 2));
    }
    list.update("anna", true);
    await settle();
    expect(events).toEqual([
      "mark 3",
      "mark 1",
      "mark 2",
      "tours 3,1,2",
      "refresh",
    ]);
  });
});

describe("a tap with a connection", () => {
  it("is sent at once, without 'not sent yet'", async () => {
    const { list, view } = openTab();
    void list.mark(3, true);
    expect(view()).toEqual({ shown: { 3: true }, notSent: [], notSaved: [] });
    await settle();
    expect([...server.found]).toEqual([3]);
    void list.mark(3, false);
    expect(view().shown).toEqual({ 3: false });
    await settle();
    expect([...server.found]).toEqual([]);
    expect(view()).toEqual(NOTHING);
  });

  it("stays shown until the lists are back, and leaves 'waiting' before", async () => {
    let back!: (all: boolean) => void;
    refresh = () => new Promise((resolve) => (back = resolve));
    const { list, view } = openTab("anna", false);
    await list.mark(3, true);
    list.update("anna", true);
    await settle();
    expect(events.at(-1)).toBe("refresh");
    expect(view()).toEqual({ shown: { 3: true }, notSent: [], notSaved: [] });
    back(true);
    await settle();
    expect(view()).toEqual(NOTHING);
  });

  it("the lists didn't come back: still shown, and asked again, not sent again", async () => {
    refresh = async () => false;
    const { list, view } = openTab();
    await list.mark(3, true);
    await settle();
    expect(view().shown).toEqual({ 3: true });
    expect(list.getState().busy).toBe(true);
    refresh = async () => true;
    await list.reload();
    await settle();
    expect(view()).toEqual(NOTHING);
    expect(events.filter((e) => e === "mark 3")).toHaveLength(1);
  });

  it("undone while it is being sent: the undo is sent after it", async () => {
    let answer!: () => void;
    server.before = () => new Promise((resolve) => (answer = resolve));
    const { list, view } = openTab();
    void list.mark(3, true);
    await settle();
    server.before = async () => {};
    void list.mark(3, false);
    await settle();
    expect(view().shown).toEqual({ 3: false });
    answer();
    await settle();
    expect(events.filter((e) => e.includes("mark"))).toEqual([
      "mark 3",
      "unmark 3",
    ]);
    expect([...server.found]).toEqual([]);
    expect(view()).toEqual(NOTHING);
    expect(await waiting()).toEqual([]);
  });
});

describe("sending fails", () => {
  const down = async () => {
    throw new TypeError("Failed to fetch");
  };

  it("the find stays, says so, and is sent at the next try", async () => {
    server.before = down;
    const { list, view } = openTab();
    await list.mark(3, true);
    await settle();
    expect(view()).toEqual({ shown: { 3: true }, notSent: [3], notSaved: [] });
    expect(list.getState().busy).toBe(true);
    // One try, not a loop.
    expect(events).toEqual(["mark 3"]);
    server.before = async () => {};
    await list.reload();
    await settle();
    expect(view()).toEqual(NOTHING);
  });

  it("without any answer it is given up after a while, and the next can go", async () => {
    vi.useFakeTimers();
    server.before = () => new Promise(() => {});
    const { list, view } = openTab();
    void list.mark(3, true);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(view().notSent).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(view().notSent).toEqual([3]);
    server.before = async () => {};
    void list.reload();
    await vi.advanceTimersByTimeAsync(100);
    expect([...server.found]).toEqual([3]);
  });

  it("the connection is back while a try still gets no answer: it is tried again right after", async () => {
    vi.useFakeTimers();
    server.before = () => new Promise(() => {});
    const { list, view } = openTab();
    void list.mark(3, true);
    await vi.advanceTimersByTimeAsync(10_000);
    server.before = async () => {};
    list.update("anna", true);
    await vi.advanceTimersByTimeAsync(6_000);
    expect([...server.found]).toEqual([3]);
    expect(view()).toEqual(NOTHING);
  });

  it("the connection is back while the second of two is on its way: both are sent once", async () => {
    const { list, view } = openTab("anna", false);
    await list.mark(3, true);
    await new Promise((r) => setTimeout(r, 2));
    await list.mark(4, true);
    let arrives = () => {};
    server.before = (id) =>
      id === 4 ? new Promise((r) => (arrives = r)) : Promise.resolve();
    list.update("anna", true);
    await settle();
    expect(events).toEqual(["mark 3", "mark 4"]);
    list.update("anna", true);
    await settle();
    arrives();
    await settle();
    expect(events).toEqual(["mark 3", "mark 4", "tours 3,4", "refresh"]);
    expect(view()).toEqual(NOTHING);
  });

  it("undone after a failed try: the server is told, it may have the find", async () => {
    server.before = down;
    const { list } = openTab();
    await list.mark(3, true);
    await settle();
    server.found.add(3); // It had arrived after all.
    list.update("anna", false);
    await list.mark(3, false);
    expect(await waiting()).toEqual([3]);
    server.before = async () => {};
    list.update("anna", true);
    await settle();
    expect([...server.found]).toEqual([]);
    expect(await waiting()).toEqual([]);
  });

  it("one that the server refuses doesn't hold up the others", async () => {
    const { list, view } = openTab("anna", false);
    await list.mark(3, true);
    await new Promise((r) => setTimeout(r, 2));
    await list.mark(4, true);
    server.before = async (id) => {
      if (id === 3) throw new ApiError(500);
    };
    list.update("anna", true);
    await settle();
    expect([...server.found]).toEqual([4]);
    expect(view()).toEqual({ shown: { 3: true }, notSent: [3], notSaved: [] });
    expect(await waiting()).toEqual([3]);
  });

  it("a cache the user no longer has: its find is dropped, also from the stored tours", async () => {
    server.before = async () => {
      throw new ApiError(404);
    };
    const { list, view } = openTab();
    openTab(); // hears it too
    await list.mark(3, true);
    await settle();
    expect(events).toEqual([
      "mark 3",
      "refresh, one gone",
      "refresh, one gone",
    ]);
    expect(view()).toEqual(NOTHING);
    expect(await waiting()).toEqual([]);
  });
});

describe("finds belong to an account", () => {
  it.each([
    ["someone else", "ben"],
    ["nobody", null],
  ])("nothing is sent while %s has the session", async (_, live) => {
    const { list, view } = openTab("anna", false);
    await list.mark(3, true);
    server.live = live;
    list.update("anna", true);
    await settle();
    expect(events).toEqual([]);
    expect(view().notSent).toEqual([3]);
    server.live = "anna";
    await list.reload();
    await settle();
    expect([...server.found]).toEqual([3]);
  });

  it("the account changes during the sending: a 404 is then no reason to drop it", async () => {
    server.before = async () => {
      server.live = "ben";
      throw new ApiError(404);
    };
    const { list } = openTab();
    await list.mark(3, true);
    await settle();
    expect(await waiting()).toEqual([3]);
  });

  it("another account doesn't see or send them, and they are there on return", async () => {
    const { list, view } = openTab("anna", false);
    await list.mark(3, true);
    server.live = "ben";
    list.update(null, true);
    expect(view()).toEqual(NOTHING);
    list.update("ben", true);
    await settle();
    expect(view()).toEqual(NOTHING);
    expect(events).toEqual([]);
    server.live = "anna";
    list.update("anna", true);
    await settle();
    expect([...server.found]).toEqual([3]);
  });
});

describe.each(["missing", "full"])("the device's storage is %s", (state) => {
  beforeEach(async () => {
    const db = fakeIndexedDb();
    db.fillUp();
    canStore = false;
    await openBrowser(state === "full" ? db.factory : undefined);
  });

  it("offline, marked to keep: waits as long as the app is open, and is sent", async () => {
    const { list, view } = openTab("anna", false);
    await list.keepFound(3);
    expect(view()).toEqual({ shown: { 3: true }, notSent: [3], notSaved: [] });
    list.update("anna", true);
    await settle();
    expect(events).toEqual(["mark 3", "tours 3", "refresh"]);
    expect(view()).toEqual(NOTHING);
  });

  it("marked to keep, and sending fails: goes on waiting", async () => {
    server.before = async () => {
      throw new ApiError(503);
    };
    const { list, view } = openTab();
    await list.keepFound(3);
    await settle();
    expect(view()).toEqual({ shown: { 3: true }, notSent: [3], notSaved: [] });
    server.before = async () => {};
    await list.reload();
    await settle();
    expect([...server.found]).toEqual([3]);
    expect(view()).toEqual(NOTHING);
  });

  it("marked to keep, and undone while it waits: nothing is sent", async () => {
    const { list, view } = openTab("anna", false);
    await list.keepFound(3);
    await list.mark(3, false);
    expect(view()).toEqual(NOTHING);
    // An ordinary mark of the same cache doesn't inherit it.
    await list.mark(3, true);
    expect(view()).toEqual({ shown: {}, notSent: [], notSaved: [3] });
    list.update("anna", true);
    await settle();
    expect(events).toEqual([]);
  });

  it("marked to keep: the next account doesn't see or send it", async () => {
    const { list, view } = openTab("anna", false);
    await list.keepFound(3);
    server.live = "ben";
    list.update("ben", true);
    await settle();
    expect(view()).toEqual(NOTHING);
    expect(list.getState().busy).toBe(false);
    expect(events).toEqual([]);
  });

  it.each([
    ["marked", [true]],
    ["marked and unmarked", [true, false]],
  ])(
    "%s in the cache window, then marked to keep, and sending fails: goes on waiting",
    async (_, taps) => {
      let fail!: () => void;
      server.before = () =>
        new Promise((_, reject) => (fail = () => reject(new ApiError(503))));
      const { list, view } = openTab();
      for (const found of taps) {
        void list.mark(3, found);
        await settle();
      }
      void list.keepFound(3);
      await settle();
      server.before = async () => {
        throw new ApiError(503);
      };
      fail();
      await settle();
      expect(view()).toEqual({
        shown: { 3: true },
        notSent: [3],
        notSaved: [],
      });
    },
  );

  it("offline: says it wasn't saved, and shows no find", async () => {
    const { list, view } = openTab("anna", false);
    await list.mark(3, true);
    expect(view()).toEqual({ shown: {}, notSent: [], notSaved: [3] });
    // It asked to try again online: by then the message is gone.
    list.update("anna", true);
    await settle();
    expect(view()).toEqual(NOTHING);
    expect(events).toEqual([]);
  });

  it("online: is sent all the same", async () => {
    const { list, view } = openTab();
    await list.mark(3, true);
    await settle();
    expect([...server.found]).toEqual([3]);
    expect(view()).toEqual(NOTHING);
  });

  it("online, and sending fails: says it wasn't saved", async () => {
    server.before = async () => {
      throw new ApiError(503);
    };
    const { list, view } = openTab();
    await list.mark(3, true);
    await settle();
    expect(view()).toEqual({ shown: {}, notSent: [], notSaved: [3] });
  });
});
