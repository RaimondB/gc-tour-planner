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
import type { FoundSource } from "@gctp/shared/auth";
import type { JSX } from "react";
import { fakeIndexedDb } from "../../lib/fake-indexed-db.js";
import type * as Finds from "./FindsProvider.js";
import type * as Note from "./NotSentNote.js";

const markCacheFound = vi.fn();
vi.mock("../../lib/api.js", () => ({
  ApiError: class extends Error {},
  fetchLiveUserId: async () => "anna",
  markCacheFound: (id: number) => markCacheFound(id),
  unmarkCacheFound: vi.fn(),
}));
vi.mock("../../lib/tour-cache.js", () => ({
  storeFindsInTours: async () => {},
}));
const cachesChanged = vi.fn(async () => true);
vi.mock("../../lib/refresh.js", () => ({
  cachesChanged: (_: unknown, foundIds?: number[]) =>
    (cachesChanged as (ids?: number[]) => Promise<boolean>)(foundIds),
}));
let online = true;
let timesBack = 0;
vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => online,
  useTimesBack: () => timesBack,
}));
vi.mock("../auth/AuthProvider.js", () => ({
  useAuth: () => ({ user: { id: "anna" } }),
}));
let foundSource: FoundSource = "gctp";
vi.mock("../auth/use-profile.js", () => ({
  useFoundSource: () => foundSource,
}));

let FindsProvider: typeof Finds.FindsProvider;
let useFinds: typeof Finds.useFinds;
let NotSentNote: typeof Note.NotSentNote;

function Marks(): JSX.Element {
  const { shown, mark } = useFinds();
  return (
    <>
      <b>{[...shown.keys()].join(",")}</b>
      {[1, 2, 9].map((id) => (
        <button key={id} onClick={() => mark(id, true)}>
          mark {id}
        </button>
      ))}
    </>
  );
}
const client = new QueryClient();
const tree = () => (
  <QueryClientProvider client={client}>
    <FindsProvider>
      <Marks />
      <NotSentNote cacheIds={[1, 2, 3]} />
    </FindsProvider>
  </QueryClientProvider>
);
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const tap = async (id: number) => {
  fireEvent.click(screen.getByText(`mark ${id}`));
  await pass(10);
};
const shown = () => document.querySelector("b")!.textContent;
const note = () => screen.getByRole("status").textContent;

beforeEach(async () => {
  const db = fakeIndexedDb();
  vi.stubGlobal("indexedDB", db.factory);
  vi.stubGlobal("IDBKeyRange", db.keyRange);
  vi.useFakeTimers();
  vi.resetModules();
  ({ FindsProvider, useFinds } = await import("./FindsProvider.js"));
  ({ NotSentNote } = await import("./NotSentNote.js"));
  online = true;
  foundSource = "gctp";
  markCacheFound.mockReset().mockResolvedValue(undefined);
  cachesChanged.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the finds of the app (FR-W8)", () => {
  it("counts what waits in the opened tour, and is empty once sent", async () => {
    online = false;
    const view = render(tree());
    expect(note()).toBe("");
    await tap(1);
    expect(note()).toBe("1 change not sent yet.");
    await tap(9); // not in this tour
    expect(note()).toBe("1 change not sent yet.");
    await tap(2);
    expect(note()).toBe("2 changes not sent yet.");
    online = true;
    view.rerender(tree());
    await pass(100);
    expect(note()).toBe("");
    expect(shown()).toBe("");
    expect(markCacheFound).toHaveBeenCalledTimes(3);
    // One refresh, and it says that these were found: nothing else changed.
    expect(cachesChanged.mock.calls).toEqual([[[1, 9, 2]]]);
  });

  it("one find refreshes that cache's details only", async () => {
    render(tree());
    await tap(1);
    expect(cachesChanged.mock.calls).toEqual([[[1]]]);
  });

  it("tries again every minute while sending fails, and then stops", async () => {
    markCacheFound.mockRejectedValue(new TypeError("Failed to fetch"));
    render(tree());
    await tap(1);
    expect(note()).toBe("1 change not sent yet.");
    expect(markCacheFound).toHaveBeenCalledTimes(1);
    await pass(60_000);
    expect(markCacheFound).toHaveBeenCalledTimes(2);
    markCacheFound.mockResolvedValue(undefined);
    await pass(60_000);
    expect(markCacheFound).toHaveBeenCalledTimes(3);
    expect(note()).toBe("");
    await pass(300_000);
    expect(markCacheFound).toHaveBeenCalledTimes(3);
  });

  it("a find that failed in a drop too short to show is sent when the connection is back", async () => {
    markCacheFound.mockRejectedValue(new TypeError("Failed to fetch"));
    const view = render(tree());
    await tap(1);
    expect(note()).toBe("1 change not sent yet.");
    markCacheFound.mockResolvedValue(undefined);
    timesBack += 1;
    view.rerender(tree());
    await pass(100);
    expect(note()).toBe("");
    expect(markCacheFound).toHaveBeenCalledTimes(2);
  });

  it("counting official finds only, a waiting find counts nowhere", async () => {
    online = false;
    const view = render(tree());
    await tap(1);
    expect(shown()).toBe("1");
    foundSource = "official";
    view.rerender(tree());
    expect(shown()).toBe("");
  });
});
