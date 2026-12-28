// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  cachesChanged,
  loadThroughRefreshes,
  reloadFailed,
  tourEdited,
  tourRemoved,
  toursChanged,
} from "./refresh.js";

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
