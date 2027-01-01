// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BoundingBox } from "@gctp/shared/geo";
import type { PlanResult } from "@gctp/shared/tours";
import { startAccountEpoch } from "../../lib/account-epoch.js";
import { setCurrentAccount } from "../../lib/account-storage.js";
import { ApiError } from "../../lib/api.js";
import { fakeIndexedDb } from "../../lib/fake-indexed-db.js";
import {
  deleteAllMaps,
  deleteMap,
  deleteMapOfDeletedTour,
  deleteMapsOf,
  readMapInfo,
  storeMap,
  type SavedMapInfo,
} from "../../lib/saved-map-store.js";
import { tourKey } from "../../lib/refresh.js";
import { readCachedTourDetail } from "../../lib/tour-cache.js";
import { MapTooLargeError } from "./download-map.js";
import { SavedMapControl } from "./SavedMapControl.js";
import { SavedMapProvider } from "./SavedMapProvider.js";

/** The device, and which maps are on it, as `account/tour`. */
const device = fakeIndexedDb();
const maps = () =>
  (device.keys() as string[][])
    .filter(([, , part]) => part === "tiles")
    .map(([account, tour]) => `${account}/${tour}`);
const put = (account: string, tour: string, day = "24") =>
  storeMap(account, tour, saved(day), new Map(), new AbortController().signal);
/** The download that runs: the test decides how it goes. */
const download = vi.hoisted(() => ({
  runs: [] as {
    area: BoundingBox;
    signal: AbortSignal;
    progress: (part: number) => void;
    done: () => void;
    fail: (error: unknown) => void;
  }[],
}));
const server = vi.hoisted(() => ({
  listed: [] as string[],
  getTour: (_id: string): Promise<unknown> => Promise.resolve(null),
}));
const connection = vi.hoisted(() => ({ online: true }));

vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => connection.online,
}));
vi.mock("../../lib/api.js", async (original) => ({
  ...(await original<object>()),
  listTours: () => Promise.resolve(server.listed.map((id) => ({ id }))),
  getTour: (id: string) => server.getTour(id),
}));
vi.mock("./download-map.js", async (original) => ({
  ...(await original<object>()),
  downloadMap: (
    area: BoundingBox,
    signal: AbortSignal,
    progress: (part: number) => void,
  ) =>
    new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("stopped")));
      download.runs.push({
        area,
        signal,
        progress,
        done: () => resolve({ tiles: new Map(), bytes: 6_200_000 }),
        fail: reject,
      });
    }),
}));

const planTo = (lng: number) =>
  ({
    polyline: {
      coordinates: [
        [5.3, 52.2],
        [lng, 52.21],
      ],
    },
    parking: { point: { coordinates: [5.3, 52.2] } },
    caches: [],
    totals: { meters: Math.round((lng - 5.3) * 68_000) },
  }) as unknown as PlanResult;
/** The server has every tour, and this is how far each one goes. */
const tourTo = (id: string, lng = 5.31) => ({ id, plan: planTo(lng) });
const saved = (day: string): SavedMapInfo => ({
  savedAt: `2026-12-${day}T10:00:00Z`,
  bytes: 6_200_000,
  area: { minLng: 5.28, minLat: 52.19, maxLng: 5.33, maxLat: 52.22 },
});

let qc: QueryClient;
const app = (tourId = "a", plan = planTo(5.31), page = true) => (
  <QueryClientProvider client={qc}>
    <SavedMapProvider>
      {page && <SavedMapControl tourId={tourId} plan={plan} />}
    </SavedMapProvider>
  </QueryClientProvider>
);
/** Let everything that waits happen. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve)));
async function open(...args: Parameters<typeof app>) {
  const view = render(app(...args));
  await settle();
  return {
    show: async (...next: Parameters<typeof app>) => {
      view.rerender(app(...next));
      await settle();
    },
  };
}
const text = () => document.querySelector(".saved-map")?.textContent;
const buttons = () =>
  screen.queryAllByRole("button").map((b) => b.textContent?.trim());
async function tap(name: string) {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
  await settle();
}
/** The download that runs now goes on like this. */
async function then(step: (run: (typeof download.runs)[number]) => void) {
  act(() => step(download.runs.at(-1)!));
  await settle();
}

beforeEach(async () => {
  vi.stubGlobal("indexedDB", device.factory);
  vi.stubGlobal("IDBKeyRange", device.keyRange);
  device.fillUp(false);
  await deleteAllMaps();
  download.runs = [];
  server.listed = ["a", "b"];
  server.getTour = (id) => Promise.resolve(tourTo(id));
  qc = new QueryClient();
  connection.online = true;
  setCurrentAccount("ann");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("saving a tour's map (FR-W9)", () => {
  it("shows the progress, and then that it is saved", async () => {
    await open();
    expect(text()?.trim()).toBe("Save map offline");
    await tap("Save map offline");
    expect(text()).toBe("Saving map… 0%Cancel");
    await then((run) => run.progress(0.404));
    expect(text()).toBe("Saving map… 40%Cancel");
    await then((run) => run.done());
    expect(text()).toMatch(/^Offline map · 6 MB · .*RefreshRemove$/);
    expect(maps()).toEqual(["ann/a"]);
  });

  it("keeps the keyboard on its button from start to end", async () => {
    await open();
    await tap("Save map offline");
    expect(document.activeElement?.textContent).toBe("Cancel");
    await then((run) => run.done());
    expect(document.activeElement?.textContent).toBe("Refresh");
    await tap("Remove");
    expect(document.activeElement?.textContent).toContain("Save map offline");
  });

  it("cancelled, the button is simply back", async () => {
    await open();
    await tap("Save map offline");
    await tap("Cancel");
    expect(download.runs[0]!.signal.aborted).toBe(true);
    expect(text()?.trim()).toBe("Save map offline");
    expect(maps()).toEqual([]);
  });

  it("says that it failed, and tries again", async () => {
    await open();
    await tap("Save map offline");
    await then((run) => run.fail(new Error("no connection")));
    expect(text()).toBe("Saving failed.Retry");
    // Another tile was already in, and only now counts.
    await then((run) => run.progress(0.33));
    expect(text()).toBe("Saving failed.Retry");
    await tap("Retry");
    await then((run) => run.done());
    expect(text()).toContain("Offline map ·");
  });

  it("saves the map of the tour as the server has it now, and the tour too", async () => {
    // Changed on another device: this page still shows the shorter one.
    server.getTour = (id) => Promise.resolve(tourTo(id, 5.5));
    qc.setQueryData(tourKey("a"), tourTo("a"));
    await open();
    await tap("Save map offline");
    expect(download.runs[0]!.area.maxLng).toBeGreaterThan(5.5);
    expect(qc.getQueryData(tourKey("a"))).toEqual(tourTo("a", 5.5));
    expect(await readCachedTourDetail("a")).toEqual(tourTo("a", 5.5));
  });

  it("fails when the server doesn't give the tour", async () => {
    server.getTour = () => Promise.reject(new Error("no connection"));
    await open();
    await tap("Save map offline");
    expect(text()).toBe("Saving failed.Retry");
    expect(download.runs).toHaveLength(0);
  });

  it("cancelled before the server gave the tour, nothing is downloaded", async () => {
    let answer!: (tour: unknown) => void;
    server.getTour = () => new Promise((resolve) => (answer = resolve));
    await open();
    await tap("Save map offline");
    await tap("Cancel");
    answer(tourTo("a"));
    await settle();
    expect(download.runs).toHaveLength(0);
    expect(text()?.trim()).toBe("Save map offline");
  });

  it("a refresh that fails leaves the old map", async () => {
    await put("ann", "a");
    await open();
    await tap("Refresh");
    await then((run) => run.fail(new Error("no connection")));
    expect(text()).toBe(
      "Refresh failed. The old map is still saved.RetryRemove",
    );
    expect(await readMapInfo("a")).toEqual(saved("24"));
  });

  it("says when there is no room, or when the tour is too large", async () => {
    device.fillUp();
    const { show } = await open();
    await tap("Save map offline");
    await then((run) => run.done());
    expect(text()).toContain("Not enough space on this device.");
    expect(buttons()).toEqual(["Retry"]);
    await show("b");
    await tap("Save map offline");
    await then((run) => run.fail(new MapTooLargeError()));
    expect(text()).toBe("This tour is too large to save its map.");
    expect(buttons()).toEqual([]);
  });

  it("a tour that was too large can be saved once it is shorter", async () => {
    server.getTour = (id) => Promise.resolve(tourTo(id, 5.9));
    const { show } = await open("a", planTo(5.9));
    await tap("Save map offline");
    await then((run) => run.fail(new MapTooLargeError()));
    await show("a", planTo(5.95));
    expect(buttons()).toEqual([]);
    await show("a", planTo(5.31));
    expect(text()?.trim()).toBe("Save map offline");
    server.getTour = (id) => Promise.resolve(tourTo(id));
    await tap("Save map offline");
    await then((run) => run.done());
    expect(text()).toContain("Offline map ·");
  });

  it("says when the route now goes outside the saved area", async () => {
    await put("ann", "a");
    await open("a", planTo(5.34));
    expect(text()).toBe("The map doesn’t cover the whole tour.RefreshRemove");
  });

  it("goes on while another page or tour is open; the next one waits", async () => {
    const { show } = await open();
    await tap("Save map offline");
    await show("b");
    expect(text()?.trim()).toBe("Save map offline");
    await tap("Save map offline");
    expect(text()).toBe("Waiting to save…Cancel");
    expect(download.runs).toHaveLength(1);
    await show("a", undefined, false);
    await then((run) => run.done());
    expect(maps()).toEqual(["ann/a"]);
    expect(download.runs).toHaveLength(2);
    await then((run) => run.done());
    await show("b");
    expect(text()).toContain("Offline map ·");
  });

  it("offline there is nothing to save or refresh", async () => {
    connection.online = false;
    const { show } = await open();
    expect(text()).toBe("This tour has no offline map.");
    expect(buttons()).toEqual([]);
    await put("ann", "b");
    await show("b");
    expect(text()).toBe("Offline map, less detailRemove");
  });

  it("offline, removing asks first", async () => {
    connection.online = false;
    await put("ann", "a");
    await open();
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    await tap("Remove");
    expect(ask).toHaveBeenCalledWith(
      "Remove this offline map? Saving it again needs a connection.",
    );
    expect(maps()).toEqual(["ann/a"]);
    ask.mockReturnValueOnce(true);
    await tap("Remove");
    expect(text()).toBe("This tour has no offline map.");
    // No button is left; the keyboard goes on from the text.
    expect(document.activeElement).toBe(screen.getByRole("status"));
  });

  it("going offline looks again: another tab may have saved it", async () => {
    const { show } = await open();
    await put("ann", "a");
    connection.online = false;
    await show();
    expect(text()).toContain("Offline map, less detail");
  });

  it("while another tab saves a map, it waits, and can be cancelled", async () => {
    let otherTabDone!: () => void;
    let last: Promise<unknown> = new Promise<void>((r) => (otherTabDone = r));
    vi.stubGlobal(
      "navigator",
      Object.create(navigator, {
        locks: {
          value: {
            request: (
              _name: string,
              { signal }: LockOptions,
              work: () => Promise<unknown>,
            ) =>
              (last = Promise.race([
                last,
                new Promise((_, stop) =>
                  signal!.addEventListener("abort", () => stop(signal!.reason)),
                ),
              ]).then(work)),
          },
        },
      }),
    );
    const { show } = await open();
    await tap("Save map offline");
    expect(text()).toBe("Waiting to save…Cancel");
    expect(download.runs).toHaveLength(0);
    otherTabDone();
    await settle();
    expect(text()).toBe("Saving map… 0%Cancel");
    expect(download.runs).toHaveLength(1);
    await then((run) => run.done());
    expect(text()).toContain("Offline map ·");

    last = new Promise(() => {}); // another tab again, for a long time
    await show("b");
    await tap("Save map offline");
    await tap("Cancel");
    expect(text()?.trim()).toBe("Save map offline");
    last = Promise.resolve();
    await tap("Save map offline");
    expect(download.runs).toHaveLength(2);
  });
});

describe("a saved map belongs to an account and a tour", () => {
  it("a change of account stops the download and stores nothing", async () => {
    await open();
    await tap("Save map offline");
    act(() => {
      startAccountEpoch();
      setCurrentAccount("ben");
    });
    await then((run) => run.done());
    expect(download.runs[0]!.signal.aborted).toBe(true);
    expect(maps()).toEqual([]);
  });

  it.each([
    ["the tour is deleted", () => deleteMapOfDeletedTour("a")],
    ["its walk goes with the consent", () => deleteMap("ann", "a")],
    ["the account is deleted", () => deleteMapsOf("ann")],
    ["the session ends", () => deleteAllMaps()],
  ])("when %s, the download stops and stores nothing", async (_, remove) => {
    await open();
    await tap("Save map offline");
    await act(() => remove());
    expect(download.runs[0]!.signal.aborted).toBe(true);
    await then((run) => run.done());
    expect(maps()).toEqual([]);
    expect(text()?.trim()).toBe("Save map offline");
  });

  it("another tour that is deleted leaves the download alone", async () => {
    await open();
    await tap("Save map offline");
    await act(() => deleteMapOfDeletedTour("b"));
    await then((run) => run.done());
    expect(maps()).toEqual(["ann/a"]);
  });

  it("goes when its tour was deleted elsewhere, but only after a 404", async () => {
    await put("ann", "a");
    await put("ann", "gone");
    await put("ann", "unsure");
    await put("ben", "gone");
    server.getTour = (id) =>
      Promise.reject(
        id === "gone" ? new ApiError(404, "", "") : new Error("no connection"),
      );
    await open();
    expect(maps()).toEqual(["ann/a", "ann/unsure", "ben/gone"]);
  });
});
