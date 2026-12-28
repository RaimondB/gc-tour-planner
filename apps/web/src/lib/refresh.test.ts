// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { cachesChanged, loadThroughRefreshes } from "./refresh.js";

// The complete list, written out: each once, and nothing else.
describe("cachesChanged", () => {
  function refreshedBy(change: (qc: QueryClient) => unknown) {
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    change(qc);
    return invalidate.mock.calls;
  }

  it("after a find: refreshes every read that shows that cache", () => {
    expect(refreshedBy((qc) => cachesChanged(qc, 7))).toEqual([
      [{ queryKey: ["caches"] }],
      [{ queryKey: ["cache-detail", 7] }],
      [{ queryKey: ["tour"] }],
      [{ queryKey: ["tours"] }],
      [{ queryKey: ["tour-footprints"] }],
      [{ queryKey: ["tour-walks"] }],
    ]);
  });

  it("when any cache may have changed: refreshes every cache's details", () => {
    expect(refreshedBy((qc) => cachesChanged(qc))).toEqual([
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
  const soon = () => new Promise((resolve) => setTimeout(resolve));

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
      void cachesChanged(qc, 7);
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
