// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

/**
 * The ad-hoc walk together with the real list of finds and the real storage of
 * both (FR-W6, FR-W8). The walk alone is in `WalkSessionProvider.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { JSX } from "react";
import { RouteProfileSettings } from "@gctp/shared/route-profiles";
import { fakeIndexedDb } from "../../lib/fake-indexed-db.js";
import type * as WalkStore from "../../lib/walk-store.js";
import type * as Finds from "../finds/FindsProvider.js";
import type * as Walk from "./WalkSessionProvider.js";

const markCacheFound = vi.fn(async (_id: number) => {});
vi.mock("../../lib/api.js", () => ({
  ApiError: class extends Error {},
  // No answer: the walk goes on without a route.
  replanWalk: () => new Promise(() => {}),
  fetchLiveUserId: async () => "anna",
  listCachesByIds: async () => ({ caches: [] }),
  markCacheFound: (id: number) => markCacheFound(id),
  unmarkCacheFound: vi.fn(),
}));
vi.mock("../../lib/tour-cache.js", () => ({
  storeFindsInTours: async () => {},
}));
vi.mock("../../lib/refresh.js", () => ({ findsChanged: async () => true }));
/** Reading the stored walk takes a while, as on a slow phone. */
const READ_MS = 30;
vi.mock("../../lib/walk-store.js", async (orig) => {
  const store = await orig<typeof WalkStore>();
  return {
    ...store,
    loadWalk: async () => {
      const walk = await store.loadWalk();
      await new Promise((resolve) => setTimeout(resolve, READ_MS));
      return walk;
    },
  };
});
let online: boolean;
vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => online,
  useTimesBack: () => 0,
}));
vi.mock("../auth/AuthProvider.js", () => ({
  useAuth: () => ({ user: { id: "anna" } }),
}));
vi.mock("../auth/use-profile.js", () => ({
  useFoundSource: () => "gctp",
  askFoundSource: async () => "gctp",
}));
vi.mock("../location/LocationProvider.js", () => ({
  useLocation: () => ({
    position: [5.12, 52.09],
    accuracyM: 10,
    enabled: true,
    enable: () => {},
  }),
}));

let FindsProvider: typeof Finds.FindsProvider;
let useFinds: typeof Finds.useFinds;
let WalkSessionProvider: typeof Walk.WalkSessionProvider;
let useWalk: typeof Walk.useWalk;

function Screen(): JSX.Element {
  const walk = useWalk();
  const { shown } = useFinds();
  const start = () =>
    walk.start({
      profileId: "p1",
      profileName: "Test",
      profile: RouteProfileSettings.parse({}),
      deadline: new Date(Date.now() + 2 * 3_600_000),
      durationMinutes: 120,
      startPoint: [5.12, 52.09],
      returnPoint: [5.12, 52.09],
    });
  return (
    <>
      <i>
        {walk.session
          ? walk.session.log.map((l) => `${l.cacheId} ${l.outcome}`).join(", ")
          : "no walk"}
      </i>
      <b>{[...shown.keys()].join(",")}</b>
      <button onClick={start}>start</button>
      <button onClick={() => walk.log(7, "found")}>found 7</button>
      <button onClick={() => walk.log(8, "skipped")}>skip 8</button>
      <button onClick={walk.end}>end</button>
    </>
  );
}
const client = new QueryClient();
const tree = () => (
  <QueryClientProvider client={client}>
    <FindsProvider>
      <WalkSessionProvider>
        <Screen />
      </WalkSessionProvider>
    </FindsProvider>
  </QueryClientProvider>
);
const wait = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const tap = async (name: string) => {
  fireEvent.click(screen.getByText(name));
  await wait(5);
};
const walk = () => document.querySelector("i")!.textContent;
const shown = () => document.querySelector("b")!.textContent;

async function openApp(indexedDb: unknown) {
  vi.stubGlobal("indexedDB", indexedDb);
  vi.resetModules();
  ({ FindsProvider, useFinds } = await import("../finds/FindsProvider.js"));
  ({ WalkSessionProvider, useWalk } = await import("./WalkSessionProvider.js"));
  const view = render(tree());
  await wait(2 * READ_MS);
  await tap("start");
  return view;
}

let db: ReturnType<typeof fakeIndexedDb>;
beforeEach(() => {
  db = fakeIndexedDb();
  vi.stubGlobal("IDBKeyRange", db.keyRange);
  online = false;
  markCacheFound.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("just after Found", () => {
  it.each([
    ["offline", false],
    ["online", true],
  ])("%s: a walk that is ended stays ended", async (_, connected) => {
    online = connected;
    await openApp(db.factory);
    await tap("found 7");
    await tap("end");
    await wait(3 * READ_MS);
    expect(walk()).toBe("no walk");
  });

  it("a Skip stays", async () => {
    await openApp(db.factory);
    await tap("found 7");
    await tap("skip 8");
    await wait(3 * READ_MS);
    expect(walk()).toBe("7 found, 8 skipped");
  });
});

// The walk says "Found is saved and sent when you're back online".
describe.each([
  ["is full", () => db.fillUp()],
  ["is missing", () => {}],
])("the device's storage %s", (state, prepare) => {
  it("a Found of the walk stays, and is sent once online, also after the walk", async () => {
    const view = await openApp(state === "is full" ? db.factory : undefined);
    prepare();
    await tap("found 7");
    await wait(3 * READ_MS);
    expect(walk()).toBe("7 found");
    expect(shown()).toBe("7");
    await tap("end");
    expect(markCacheFound).not.toHaveBeenCalled();
    online = true;
    view.rerender(tree());
    await wait(3 * READ_MS);
    expect(markCacheFound.mock.calls).toEqual([[7]]);
    expect(shown()).toBe("");
  });
});
