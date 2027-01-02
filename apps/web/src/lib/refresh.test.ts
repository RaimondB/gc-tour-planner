// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  cachesChanged,
  findsChanged,
  loadThroughRefreshes,
  reloadFailed,
  tourEdited,
  tourLoaded,
  tourRemoved,
  toursChanged,
} from "./refresh.js";
import type { SavedTourDetail } from "@gctp/shared/tours";

/** What a change loads again. */
function refreshedBy(change: (qc: QueryClient) => unknown) {
  const qc = new QueryClient();
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  change(qc);
  return invalidate.mock.calls;
}
const soon = () => new Promise((resolve) => setTimeout(resolve));

describe("reloadFailed", () => {
  it("loads again only what is on screen and ended in an error", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let works = false;
    const load = (name: string, fails: boolean) =>
      vi.fn(() =>
        fails && !works
          ? Promise.reject(new TypeError("no connection"))
          : Promise.resolve(name),
      );
    const failed = load("caches", true);
    const good = load("tours", false);
    const gone = load("tour", true);
    const off = load("walks", true);
    const observe = (
      name: string,
      queryFn: () => Promise<string>,
      enabled = true,
    ) => new QueryObserver(qc, { queryKey: [name], queryFn, enabled });
    const observers = [
      observe("caches", failed),
      observe("tours", good),
      observe("tour", gone),
      observe("walks", off),
    ];
    const stops = observers.map((o) => o.subscribe(() => {}));
    await vi.waitFor(() =>
      expect(off.mock.settledResults[0]?.type).toBe("rejected"),
    );
    stops[2]!(); // its screen was closed
    observers[3]!.setOptions({
      queryKey: ["walks"],
      queryFn: off,
      enabled: false,
    });

    works = true;
    await reloadFailed(qc);
    expect(observers[0]!.getCurrentResult().data).toBe("caches");
    expect(failed).toHaveBeenCalledTimes(2);
    for (const other of [good, gone, off])
      expect(other).toHaveBeenCalledTimes(1);
    for (const stop of stops) stop();
  });
});

it("tourLoaded: a loaded tour shows the new copy, another one isn't added", () => {
  const qc = new QueryClient();
  const copy = (id: string, name: string) => ({ id, name }) as SavedTourDetail;
  const before = copy("a", "Heath");
  qc.setQueryData(["tour", "a"], before);
  tourLoaded(qc, copy("a", "Heath"));
  expect(qc.getQueryData(["tour", "a"])).toBe(before);
  tourLoaded(qc, copy("a", "Forest"));
  expect(qc.getQueryData(["tour", "a"])).toEqual(copy("a", "Forest"));
  tourLoaded(qc, copy("b", "Dunes"));
  expect(qc.getQueryCache().getAll()).toHaveLength(1);
});

// The complete list, written out: each once, and nothing else.
describe("cachesChanged", () => {
  it("after finds: refreshes every read that shows those caches, not the parkings", () => {
    expect(refreshedBy((qc) => cachesChanged(qc, [7, 8]))).toEqual([
      [{ queryKey: ["caches"] }],
      [{ queryKey: ["cache-detail", 7] }],
      [{ queryKey: ["cache-detail", 8] }],
      [{ queryKey: ["tour"] }],
      [{ queryKey: ["tours"] }],
      [{ queryKey: ["tour-footprints"] }],
      [{ queryKey: ["tour-walks"] }],
    ]);
  });

  it("when any cache may have changed: every cache's details and the parkings too", () => {
    expect(refreshedBy((qc) => cachesChanged(qc))).toEqual([
      [{ queryKey: ["parking-options"] }],
      [{ queryKey: ["caches"] }],
      [{ queryKey: ["cache-detail"] }],
      [{ queryKey: ["tour"] }],
      [{ queryKey: ["tours"] }],
      [{ queryKey: ["tour-footprints"] }],
      [{ queryKey: ["tour-walks"] }],
    ]);
  });

  /** A list on screen; the test answers its loads, in any order. */
  function listOnScreen() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const loads: { answer: (v: string) => void; fail: () => void }[] = [];
    const observer = new QueryObserver(qc, {
      queryKey: ["caches"],
      queryFn: () =>
        new Promise<string>((resolve, reject) => {
          loads.push({
            answer: resolve,
            fail: () => reject(new Error("503")),
          });
        }),
    });
    const stop = observer.subscribe(() => {});
    const shown = () => observer.getCurrentResult().data;
    return { qc, loads, shown, stop };
  }

  it("doesn't wait for the parkings", async () => {
    const { qc, loads, stop } = listOnScreen();
    loads[0]!.answer("before");
    const parkings = new QueryObserver(qc, {
      queryKey: ["parking-options", [1]],
      queryFn: () => new Promise<string>(() => {}),
    });
    const stopParkings = parkings.subscribe(() => {});
    await soon();
    const refreshed = cachesChanged(qc);
    await soon();
    loads[1]!.answer("after");
    expect(await refreshed).toBe(true);
    stopParkings();
    stop();
  });

  it("starts a first load again: its answer may be from before the change", async () => {
    const { qc, loads, shown, stop } = listOnScreen();
    const refreshed = cachesChanged(qc);
    await soon();
    expect(loads).toHaveLength(2);
    loads[0]!.answer("before");
    await soon();
    expect(shown()).toBeUndefined();
    loads[1]!.answer("after");
    expect(await refreshed).toBe(true);
    expect(shown()).toBe("after");
    stop();
  });

  it("who waits for one load gets the answer, however often it is restarted", async () => {
    const qc = new QueryClient();
    const answers: ((v: string) => void)[] = [];
    const details = loadThroughRefreshes(qc, {
      queryKey: ["cache-detail", 7],
      queryFn: () => new Promise<string>((resolve) => answers.push(resolve)),
    });
    for (let times = 2; times <= 4; times++) {
      await soon();
      void cachesChanged(qc, [7]);
      await soon();
      expect(answers).toHaveLength(times);
    }
    answers.at(-1)!("after");
    expect(await details).toBe("after");
  });

  it("a load ended for good isn't asked again, as when the account changes", async () => {
    const qc = new QueryClient();
    const queryFn = vi.fn(() => new Promise<string>(() => {}));
    const load = loadThroughRefreshes(qc, {
      queryKey: ["cache-detail", 7],
      queryFn,
    });
    const ended = expect(load).rejects.toThrow();
    await soon();
    await qc.cancelQueries();
    await ended;
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("who waits for one load hears that it failed", async () => {
    const load = loadThroughRefreshes(new QueryClient(), {
      queryKey: ["cache-detail", 7],
      queryFn: () => Promise.reject(new Error("503")),
    });
    await expect(load).rejects.toThrow("503");
  });

  it("says whether everything on screen is back", async () => {
    const { qc, loads, shown, stop } = listOnScreen();
    loads[0]!.answer("before");
    await soon();
    const refreshed = cachesChanged(qc);
    let done = false;
    void refreshed.then(() => (done = true));
    await soon();
    expect(done).toBe(false);
    loads[1]!.fail();
    expect(await refreshed).toBe(false);
    expect(shown()).toBe("before");
    stop();
  });
});

describe("findsChanged", () => {
  const cache = (id: number, foundByMe = false) => ({ id, foundByMe });
  const list = (...caches: object[]) => ({ caches });
  const EVERYTHING = ["caches", { radiusM: 9, excludeFound: undefined }];
  const NOT_FOUND = ["caches", { radiusM: 9, excludeFound: true }];
  const LOADED_AT = 1000;

  /** The app with these answers loaded; the test counts and gives new ones. */
  function app() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    const stops: (() => void)[] = [];
    /** `onScreen` with data: loaded before. Without: its first load goes on. */
    const has = (queryKey: unknown[], data?: unknown, onScreen = true) => {
      const answers: ((v: unknown) => void)[] = [];
      if (data) qc.setQueryData(queryKey, data, { updatedAt: LOADED_AT });
      const observer = new QueryObserver(qc, {
        queryKey,
        queryFn: () => new Promise<unknown>((resolve) => answers.push(resolve)),
      });
      if (onScreen) stops.push(observer.subscribe(() => {}));
      return { answers, data: () => qc.getQueryData(queryKey) };
    };
    return { qc, has, close: () => stops.forEach((stop) => stop()) };
  }
  const tour = (...ids: number[]) => ({
    id: "a",
    plan: { orderedCacheIds: ids },
  });
  const footprint = (...cacheIds: number[]) => [{ id: "a", cacheIds }];

  it("changes only that cache in the lists that are loaded, and loads none", async () => {
    const { qc, has, close } = app();
    const other = cache(2);
    const all = has(EVERYTHING, list(cache(1), other));
    const open = has(NOT_FOUND, list(cache(1), other));
    const byIds = has(["caches", "by-ids", [1, 5]], list(cache(1), cache(5)));
    const offScreen = has(
      ["caches", { radiusM: 5 }],
      list(cache(1), other),
      false,
    );
    has(["tour-footprints"], []);

    expect(await findsChanged(qc, new Map([[1, true]]))).toBe(true);
    expect(all.data()).toEqual(list(cache(1, true), other));
    expect((all.data() as { caches: object[] }).caches[1]).toBe(other);
    expect(open.data()).toEqual(list(other));
    expect(byIds.data()).toEqual(list(cache(1, true), cache(5)));
    expect(offScreen.data()).toEqual(list(cache(1, true), other));
    for (const { answers } of [all, open, byIds, offScreen])
      expect(answers).toHaveLength(0);
    // As old as it was: it doesn't stay on screen longer than otherwise.
    expect(qc.getQueryState(EVERYTHING)).toMatchObject({
      dataUpdatedAt: LOADED_AT,
      isInvalidated: false,
    });
    close();
  });

  it("a list without the cache stays the same object: nothing is drawn for it", async () => {
    const { qc, has, close } = app();
    const lists = [EVERYTHING, NOT_FOUND].map((key) =>
      has(key, list(cache(2))),
    );
    const before = lists.map((l) => l.data());
    await findsChanged(qc, new Map([[1, true]]));
    lists.forEach((l, i) => expect(l.data()).toBe(before[i]));
    close();
  });

  it("several finds at once, also when one was taken back", async () => {
    const { qc, has, close } = app();
    const all = has(EVERYTHING, list(cache(1), cache(2, true), cache(3)));
    await findsChanged(
      qc,
      new Map([
        [1, true],
        [2, false],
      ]),
    );
    expect(all.data()).toEqual(list(cache(1, true), cache(2), cache(3)));
    close();
  });

  it("no longer found: a list without found caches that lacks it is loaded again", async () => {
    const { qc, has, close } = app();
    const all = has(EVERYTHING, list(cache(1, true)));
    const lacks = has(NOT_FOUND, list(cache(2)));
    const holds = has(
      ["caches", { radiusM: 5, excludeFound: true }],
      list(cache(1)),
    );
    has(["tour-footprints"], []);
    const done = findsChanged(qc, new Map([[1, false]]));
    await soon();
    expect(all.data()).toEqual(list(cache(1)));
    expect(all.answers).toHaveLength(0);
    expect(holds.answers).toHaveLength(0);
    expect(lacks.answers).toHaveLength(1);
    lacks.answers[0]!(list(cache(1), cache(2)));
    expect(await done).toBe(true);
    close();
  });

  it("a first load on its way starts again: its answer may be from before the find", async () => {
    const { qc, has, close } = app();
    const all = has(EVERYTHING);
    const done = findsChanged(qc, new Map([[1, true]]));
    await soon();
    expect(all.answers).toHaveLength(2);
    all.answers[0]!(list(cache(1)));
    await soon();
    expect(all.data()).toBeUndefined();
    all.answers[1]!(list(cache(1, true)));
    expect(await done).toBe(true);
    expect(all.data()).toEqual(list(cache(1, true)));
    close();
  });

  it("while a list is loaded again after an import, what was imported still comes", async () => {
    const { qc, has, close } = app();
    const all = has(EVERYTHING, list(cache(1)));
    void cachesChanged(qc);
    await soon();
    const done = findsChanged(qc, new Map([[1, true]]));
    await soon();
    expect(all.answers).toHaveLength(2);
    all.answers[1]!(list(cache(1, true), cache(2)));
    expect(await done).toBe(true);
    expect(all.data()).toEqual(list(cache(1, true), cache(2)));
    close();
  });

  it("an outdated list that isn't on screen stays outdated", async () => {
    const { qc, has, close } = app();
    const all = has(EVERYTHING, list(cache(1)), false);
    void cachesChanged(qc);
    await findsChanged(qc, new Map([[1, true]]));
    expect(qc.getQueryState(EVERYTHING)?.isInvalidated).toBe(true);
    expect(all.answers).toHaveLength(0);
    close();
  });

  it.each([
    ["in no saved tour", []],
    ["in a saved tour", [1]],
  ])(
    "loads the grids, which count caches, and the walks again: a cache %s",
    async (_, inTour) => {
      const { qc, has, close } = app();
      has(["tour-footprints"], footprint(...inTour));
      const reads = [
        ["caches", "density-grid", "x"],
        ["caches", "freshness-grid", "x"],
        ["tour-walks", "a"],
        // A walk counts the finds outside its tour too.
        ["tours", "outings"],
      ].map((key) => has(key, ["before"]));
      void findsChanged(qc, new Map([[1, true]]));
      await soon();
      for (const { answers } of reads) expect(answers).toHaveLength(1);
      close();
    },
  );

  it("the cache is in no saved tour: no tour, list of tours or route is loaded", async () => {
    const { qc, has, close } = app();
    const reads = [
      has(["tour", "a"], tour(2, 3)),
      has(["tours"], [{ id: "a" }]),
      has(["tour-footprints"], footprint(2, 3)),
    ];
    expect(await findsChanged(qc, new Map([[1, true]]))).toBe(true);
    for (const { answers } of reads) expect(answers).toHaveLength(0);
    close();
  });

  it("the cache is in a saved tour: that tour and the lists are loaded, no other tour", async () => {
    const { qc, has, close } = app();
    const reads = [
      has(["tour", "a"], tour(1, 2)),
      has(["tours"], [{ id: "a" }]),
      has(["tour-footprints"], footprint(1, 2)),
    ];
    const other = has(["tour", "b"], tour(3));
    const done = findsChanged(qc, new Map([[1, true]]));
    await soon();
    for (const { answers } of reads) {
      expect(answers).toHaveLength(1);
      answers[0]!(["after"]);
    }
    expect(other.answers).toHaveLength(0);
    expect(await done).toBe(true);
    close();
  });

  it.each([
    ["aren't loaded", undefined],
    ["are outdated", footprint(2)],
  ])("the routes %s: the tours are loaded again", async (_, data) => {
    const { qc, has, close } = app();
    const tours = has(["tours"], [{ id: "a" }]);
    if (data) {
      has(["tour-footprints"], data);
      void qc.invalidateQueries({ queryKey: ["tour-footprints"] });
    }
    void findsChanged(qc, new Map([[1, true]]));
    await soon();
    expect(tours.answers).toHaveLength(1);
    close();
  });
});

describe("toursChanged", () => {
  it("with a tour: that one, and the lists it is in", () => {
    expect(refreshedBy((qc) => toursChanged(qc, "a"))).toEqual([
      [{ queryKey: ["tour", "a"] }],
      [{ queryKey: ["tours"] }],
      [{ queryKey: ["tour-footprints"] }],
      [{ queryKey: ["tour-walks", "a"] }],
    ]);
  });

  it("without: every tour", () => {
    expect(refreshedBy((qc) => toursChanged(qc))).toEqual([
      [{ queryKey: ["tour"] }],
      [{ queryKey: ["tours"] }],
      [{ queryKey: ["tour-footprints"] }],
      [{ queryKey: ["tour-walks"] }],
    ]);
  });
});

describe("tourEdited", () => {
  const tours = [
    { id: "a", name: "A", isShared: false },
    { id: "b", name: "B", isShared: false },
  ];

  it("changes that tour everywhere, and loads nothing", () => {
    const calls = refreshedBy((qc) => {
      qc.setQueryData(["tour", "a"], tours[0]);
      qc.setQueryData(["tour", "b"], tours[1]);
      qc.setQueryData(["tours"], tours);
      qc.setQueryData(["tour-footprints"], tours);
      tourEdited(qc, "a", { name: "New" });
      const renamed = [{ ...tours[0], name: "New" }, tours[1]];
      expect(qc.getQueryData(["tour", "a"])).toEqual(renamed[0]);
      expect(qc.getQueryData(["tour", "b"])).toEqual(tours[1]);
      expect(qc.getQueryData(["tours"])).toEqual(renamed);
      expect(qc.getQueryData(["tour-footprints"])).toEqual(renamed);
    });
    expect(calls).toEqual([]);
  });

  it("leaves the map's tours alone when their name stays", () => {
    const qc = new QueryClient();
    qc.setQueryData(["tour-footprints"], tours);
    tourEdited(qc, "a", { isShared: true });
    expect(qc.getQueryData(["tour-footprints"])).toBe(tours);
  });

  it("a list that had to be loaded again still has to, and is as old as it was", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["tours"], tours, { updatedAt: 1000 });
    await qc.invalidateQueries({ queryKey: ["tours"] });
    tourEdited(qc, "a", { isShared: true });
    expect(qc.getQueryState(["tours"])).toMatchObject({
      data: [{ id: "a", isShared: true }, { id: "b" }],
      dataUpdatedAt: 1000,
      isInvalidated: true,
    });
  });

  it("an answer from before the change doesn't bring the old name back", async () => {
    const qc = new QueryClient();
    const answers: ((v: typeof tours) => void)[] = [];
    const observer = new QueryObserver(qc, {
      queryKey: ["tours"],
      queryFn: () =>
        new Promise<typeof tours>((resolve) => answers.push(resolve)),
      initialData: tours,
    });
    const stop = observer.subscribe(() => {});
    await soon();
    expect(answers).toHaveLength(1);
    tourEdited(qc, "a", { name: "New" });
    await soon();
    expect(answers).toHaveLength(2);
    answers[0]!(tours);
    await soon();
    expect(observer.getCurrentResult().data?.[0]?.name).toBe("New");
    stop();
  });
});

describe("tourRemoved", () => {
  it("forgets the tour and its walks, and loads the lists again", () => {
    const calls = refreshedBy((qc) => {
      for (const id of ["a", "b"]) {
        qc.setQueryData(["tour", id], { id });
        qc.setQueryData(["tour-walks", id], []);
      }
      tourRemoved(qc, "a");
      expect(qc.getQueryData(["tour", "a"])).toBeUndefined();
      expect(qc.getQueryData(["tour-walks", "a"])).toBeUndefined();
      expect(qc.getQueryData(["tour", "b"])).toEqual({ id: "b" });
      expect(qc.getQueryData(["tour-walks", "b"])).toEqual([]);
    });
    expect(calls).toEqual([
      [{ queryKey: ["tours"] }],
      [{ queryKey: ["tour-footprints"] }],
    ]);
  });
});
