// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { JSX } from "react";
import { RouteProfileSettings } from "@gctp/shared/route-profiles";
import type { WalkReplanInput } from "@gctp/shared/walks";

const replanWalk = vi.fn();
const markCacheFound = vi.fn();
const fetchLiveUserId = vi.fn();
const listCachesByIds = vi.fn();
class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterS?: number,
  ) {
    super(String(status));
  }
}
vi.mock("../../lib/api.js", () => ({
  ApiError,
  // Ends on abort, as a fetch does.
  replanWalk: (input: WalkReplanInput, signal?: AbortSignal) =>
    Promise.race([
      replanWalk(input, signal),
      new Promise((_, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason)),
      ),
    ]),
  markCacheFound: (id: number) => markCacheFound(id),
  fetchLiveUserId: () => fetchLiveUserId(),
  listCachesByIds: (ids: readonly number[]) => listCachesByIds(ids),
}));

let mockOnline = true;
vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => mockOnline,
}));
let mockUser: { id: string } | null = { id: "u1" };
/** Whose session the server sees. */
let liveUser: string | null = "u1";
/** The account cache 7 belongs to. */
const OWNER_OF_7 = "u1";
vi.mock("../auth/AuthProvider.js", () => ({
  useAuth: () => ({ user: mockUser }),
}));
let mockPosition: [number, number] | null = [5.12, 52.09];
vi.mock("../location/LocationProvider.js", () => ({
  useLocation: () => ({
    position: mockPosition,
    accuracyM: 10,
    enabled: true,
    enable: () => {},
  }),
}));

let stored: unknown = null;
let unowned: unknown = null;
const saveWalk = vi.fn((s: unknown) => {
  stored = s;
  return Promise.resolve();
});
/** The unsent finds on this device, as `user:cache`. */
const unsent = new Set<string>();
vi.mock("../../lib/walk-store.js", () => ({
  loadUnsentFinds: (userId: string) =>
    Promise.resolve(
      [...unsent]
        .filter((k) => k.startsWith(`${userId}:`))
        .map((k) => Number(k.split(":")[1])),
    ),
  removeUnsentFind: (userId: string, id: number) => {
    unsent.delete(`${userId}:${id}`);
    return Promise.resolve();
  },
  saveWalk: (s: unknown) => saveWalk(s),
  loadWalk: () => {
    if (stored && !(stored as { userId?: string }).userId) {
      unowned = stored;
      stored = null;
    }
    return Promise.resolve(stored);
  },
  loadUnownedWalk: () => Promise.resolve(unowned),
  claimWalk: (s: unknown) => {
    stored = s;
    unowned = null;
    return Promise.resolve();
  },
  clearWalk: (finds?: { userId: string; cacheIds: number[] }) => {
    stored = null;
    for (const id of finds?.cacheIds ?? [])
      unsent.add(`${finds!.userId}:${id}`);
    return Promise.resolve();
  },
}));

const { WalkSessionProvider, useWalk } = await import(
  "./WalkSessionProvider.js"
);

const STOP = {
  cacheId: 7,
  code: "GC7",
  name: "Seven",
  type: "Traditional" as const,
  location: [5.121, 52.091] as [number, number],
  arriveAt: "2026-11-17T10:10:00.000Z",
  leaveAt: "2026-11-17T10:15:00.000Z",
};
const PLAN = {
  feasible: true,
  kept: "new",
  reason: "",
  order: [STOP],
  returnAt: "2026-11-17T10:30:00.000Z",
  leaveLastBy: "2026-11-17T11:30:00.000Z",
  slackMinutes: 60,
  minutesToReturn: 0,
  geometry: null,
  nextLeg: null,
  candidates: 1,
};

function Harness(): JSX.Element {
  const w = useWalk();
  return (
    <div>
      <span data-testid="hydrated">{String(w.hydrated)}</span>
      <span data-testid="active">{w.session ? "yes" : "no"}</span>
      <span data-testid="stops">{w.session?.plan?.order.length ?? -1}</span>
      <span data-testid="log">
        {w.session?.log.map((l) => l.outcome).join(",")}
      </span>
      <span data-testid="finds">{w.session?.pendingFinds.join(",")}</span>
      <span data-testid="pending">{String(w.session?.pendingStart)}</span>
      <span data-testid="track">{w.session?.track.length ?? -1}</span>
      <span data-testid="error">{w.error}</span>
      <button
        onClick={() =>
          w.start({
            profileId: "p1",
            profileName: "Test",
            profile: RouteProfileSettings.parse({}),
            deadline: new Date(Date.now() + 2 * 3_600_000),
            durationMinutes: 120,
            startPoint: [5.12, 52.09],
            returnPoint: [5.12, 52.09],
          })
        }
      >
        start
      </button>
      <button
        onClick={() =>
          w.start({
            profileId: "p1",
            profileName: "Test",
            profile: RouteProfileSettings.parse({}),
            deadline: new Date(Date.now() + 3_600_000),
            durationMinutes: 60,
            startPoint: [5.2, 52.09],
            returnPoint: [5.2, 52.09],
          })
        }
      >
        start-away
      </button>
      <button onClick={() => w.log(7, "found")}>found</button>
      <button onClick={() => w.end()}>end</button>
      <button onClick={() => w.replanNow()}>replan</button>
      <button onClick={() => w.startNow()}>start-now</button>
      <button onClick={() => w.lockNext(null)}>unlock</button>
      <button onClick={() => void w.previewLock(8).then(() => w.lockNext(8))}>
        go-here-next
      </button>
    </div>
  );
}

function tree(): JSX.Element {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <WalkSessionProvider>
        <Harness />
      </WalkSessionProvider>
    </QueryClientProvider>
  );
}

function renderProvider() {
  return render(tree());
}

type View = ReturnType<typeof renderProvider>;

/** Re-render with the connection and the account as given. */
async function become(
  view: View,
  next: { online?: boolean; user?: string | null; live?: string | null },
): Promise<void> {
  if (next.online !== undefined) mockOnline = next.online;
  if (next.user !== undefined) {
    mockUser = next.user === null ? null : { id: next.user };
    liveUser = next.user;
  }
  if (next.live !== undefined) liveUser = next.live;
  await act(async () => view.rerender(tree()));
}

/** Start a walk, lose the connection and tap Found on cache 7. */
async function foundOffline(): Promise<View> {
  const view = renderProvider();
  await waitFor(() =>
    expect(screen.getByTestId("hydrated").textContent).toBe("true"),
  );
  fireEvent.click(screen.getByText("start"));
  await waitFor(() =>
    expect(screen.getByTestId("stops").textContent).toBe("1"),
  );
  await become(view, { online: false });
  fireEvent.click(screen.getByText("found"));
  expect(screen.getByTestId("finds").textContent).toBe("7");
  return view;
}

/** Close the app and open it again. */
async function reopen(): Promise<View> {
  cleanup();
  const view = renderProvider();
  await waitFor(() =>
    expect(screen.getByTestId("hydrated").textContent).toBe("true"),
  );
  return view;
}

beforeEach(() => {
  stored = null;
  unowned = null;
  unsent.clear();
  mockOnline = true;
  liveUser = "u1";
  fetchLiveUserId.mockReset().mockImplementation(async () => liveUser);
  listCachesByIds.mockReset().mockImplementation(async (ids: number[]) => ({
    caches: ids
      .filter((id) => id === 7 && liveUser === OWNER_OF_7)
      .map((id) => ({ id })),
  }));
  mockUser = { id: "u1" };
  mockPosition = [5.12, 52.09];
  replanWalk.mockReset().mockResolvedValue(PLAN);
  markCacheFound.mockReset().mockResolvedValue({ created: true });
  saveWalk.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("WalkSessionProvider (FR-T18)", () => {
  it("starts a walk: persisted at once, then planned from here", async () => {
    renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("hydrated").textContent).toBe("true"),
    );
    fireEvent.click(screen.getByText("start"));
    expect(saveWalk).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId("stops").textContent).toBe("1"),
    );
    const input = replanWalk.mock.calls[0]![0] as WalkReplanInput;
    expect(input.position).toEqual([5.12, 52.09]);
    expect(input.returnPoint).toEqual([5.12, 52.09]);
    expect(input.visitedIds).toEqual([]);
  });

  it("logs Found, sends it as visited on the next replan, and marks it found", async () => {
    renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("hydrated").textContent).toBe("true"),
    );
    fireEvent.click(screen.getByText("start"));
    await waitFor(() =>
      expect(screen.getByTestId("stops").textContent).toBe("1"),
    );
    fireEvent.click(screen.getByText("found"));
    await waitFor(() => expect(replanWalk).toHaveBeenCalledTimes(2));
    expect(
      (replanWalk.mock.calls[1]![0] as WalkReplanInput).visitedIds,
    ).toEqual([7]);
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledWith(7));
    await waitFor(() =>
      expect(screen.getByTestId("finds").textContent).toBe(""),
    );
  });

  it("queues Found while offline and sends it once back online", async () => {
    const view = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("hydrated").textContent).toBe("true"),
    );
    fireEvent.click(screen.getByText("start"));
    await waitFor(() =>
      expect(screen.getByTestId("stops").textContent).toBe("1"),
    );
    mockOnline = false;
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <WalkSessionProvider>
          <Harness />
        </WalkSessionProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText("found"));
    expect(screen.getByTestId("finds").textContent).toBe("7");
    expect(markCacheFound).not.toHaveBeenCalled();
    mockOnline = true;
    await act(async () => {
      view.rerender(
        <QueryClientProvider client={new QueryClient()}>
          <WalkSessionProvider>
            <Harness />
          </WalkSessionProvider>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledWith(7));
  });

  it("resumes a stored walk after a reload", async () => {
    renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("hydrated").textContent).toBe("true"),
    );
    fireEvent.click(screen.getByText("start"));
    await waitFor(() =>
      expect(screen.getByTestId("stops").textContent).toBe("1"),
    );
    cleanup();
    renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("active").textContent).toBe("yes"),
    );
    expect(screen.getByTestId("stops").textContent).toBe("1");
  });

  it("drops the walk when the user signs out", async () => {
    const view = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("hydrated").textContent).toBe("true"),
    );
    fireEvent.click(screen.getByText("start"));
    await waitFor(() =>
      expect(screen.getByTestId("active").textContent).toBe("yes"),
    );
    mockUser = null;
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <WalkSessionProvider>
          <Harness />
        </WalkSessionProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("active").textContent).toBe("no"),
    );
    expect(stored).toBeNull();
  });

  it("starting from a map point: plans from there, tracks nothing until arrival", async () => {
    const view = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("hydrated").textContent).toBe("true"),
    );
    fireEvent.click(screen.getByText("start-away"));
    await waitFor(() => expect(replanWalk).toHaveBeenCalled());
    const input = replanWalk.mock.calls[0]![0] as WalkReplanInput;
    expect(input.position).toEqual([5.2, 52.09]);
    expect(screen.getByTestId("pending").textContent).toBe("true");
    expect(screen.getByTestId("track").textContent).toBe("0");

    // Arrive at the start point → the walk starts.
    mockPosition = [5.2001, 52.0901];
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <WalkSessionProvider>
          <Harness />
        </WalkSessionProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("pending").textContent).toBe("false"),
    );
  });

  it("a manual Replan plans fresh: it doesn't ask to keep the current route", async () => {
    renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("hydrated").textContent).toBe("true"),
    );
    fireEvent.click(screen.getByText("start"));
    await waitFor(() =>
      expect(screen.getByTestId("stops").textContent).toBe("1"),
    );
    fireEvent.click(screen.getByText("replan"));
    await waitFor(() => expect(replanWalk).toHaveBeenCalledTimes(2));
    expect(
      (replanWalk.mock.calls[1]![0] as WalkReplanInput).previousOrder,
    ).toEqual([]);
  });
});

describe("Found offline, walk ended before reconnecting (FR-W6)", () => {
  it("sends the find once back online", async () => {
    const view = await foundOffline();
    await act(async () => fireEvent.click(screen.getByText("end")));
    expect(screen.getByTestId("active").textContent).toBe("no");
    expect(markCacheFound).not.toHaveBeenCalled();
    await become(view, { online: true });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledWith(7));

    // Sent once: not again on the next reconnect.
    await become(view, { online: false });
    await become(view, { online: true });
    expect(markCacheFound).toHaveBeenCalledTimes(1);
  });

  it("still sends it when the app was closed in between", async () => {
    await foundOffline();
    await act(async () => fireEvent.click(screen.getByText("end")));
    const view = await reopen();
    expect(screen.getByTestId("active").textContent).toBe("no");
    expect(markCacheFound).not.toHaveBeenCalled();
    await become(view, { online: true });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledWith(7));
  });

  it("tries a failed send again the next time it comes online", async () => {
    const view = await foundOffline();
    await act(async () => fireEvent.click(screen.getByText("end")));
    markCacheFound.mockRejectedValueOnce(new ApiError(503));
    await become(view, { online: true });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledTimes(1));
    await become(view, { online: false });
    await become(view, { online: true });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledTimes(2));
  });

  it("gives up on a cache the server no longer has, and still sends the rest", async () => {
    const view = await foundOffline();
    await act(async () => fireEvent.click(screen.getByText("end")));
    unsent.add("u1:8");
    markCacheFound.mockRejectedValueOnce(new ApiError(404));
    await become(view, { online: true });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledWith(8));
    await become(view, { online: false });
    await become(view, { online: true });
    expect(markCacheFound.mock.calls).toEqual([[7], [8]]);
  });

  it("signing out keeps the find for the account that logged it", async () => {
    const view = await foundOffline();
    await become(view, { user: null });
    expect(screen.getByTestId("active").textContent).toBe("no");
    await become(view, { online: true });
    await become(view, { user: "u2" });
    expect(markCacheFound).not.toHaveBeenCalled();
    await become(view, { user: "u1" });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledWith(7));
  });

  it("a walk left running is not sent, or shown, to the next account", async () => {
    await foundOffline();
    // The sign-in lapsed while the app was closed; someone else signs in.
    mockUser = null;
    const view = await reopen();
    await become(view, { online: true });
    expect(markCacheFound).not.toHaveBeenCalled();
    await become(view, { user: "u2" });
    expect(screen.getByTestId("active").textContent).toBe("no");
    expect(markCacheFound).not.toHaveBeenCalled();
    await become(view, { user: null });
    await become(view, { user: "u1" });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledWith(7));
  });

  it("waits until the server confirms the account that logged it", async () => {
    const view = await foundOffline();
    await act(async () => fireEvent.click(screen.getByText("end")));
    markCacheFound.mockImplementation(async () => {
      if (liveUser !== OWNER_OF_7) throw new ApiError(404);
      return { created: true };
    });
    await become(view, { online: true, live: "u2" });
    await become(view, { online: false });
    await become(view, { online: true, live: null });
    expect(markCacheFound).not.toHaveBeenCalled();
    expect([...unsent]).toEqual(["u1:7"]);

    await become(view, { online: false });
    await become(view, { online: true, live: "u1" });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledWith(7));
    await waitFor(() => expect(unsent.size).toBe(0));
  });

  it("waits when the server can't say who is signed in", async () => {
    const view = await foundOffline();
    await act(async () => fireEvent.click(screen.getByText("end")));
    fetchLiveUserId.mockRejectedValue(new TypeError("Failed to fetch"));
    await become(view, { online: true });
    expect(markCacheFound).not.toHaveBeenCalled();
    expect([...unsent]).toEqual(["u1:7"]);
  });

  it("keeps the find when the account changes while it is being sent", async () => {
    const view = await foundOffline();
    await act(async () => fireEvent.click(screen.getByText("end")));
    markCacheFound.mockImplementation(async () => {
      liveUser = "u2";
      throw new ApiError(404);
    });
    await become(view, { online: true });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledTimes(1));
    expect([...unsent]).toEqual(["u1:7"]);
  });
});

describe("Found offline in a walk that is still running (FR-W6)", () => {
  it("gives up on a cache the server no longer has", async () => {
    const view = await foundOffline();
    markCacheFound.mockRejectedValue(new ApiError(404));
    await become(view, { online: true });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("finds").textContent).toBe(""),
    );
    await become(view, { online: false });
    await become(view, { online: true });
    expect(markCacheFound).toHaveBeenCalledTimes(1);
  });

  it("waits until the server confirms the account", async () => {
    const view = await foundOffline();
    markCacheFound.mockRejectedValue(new ApiError(404));
    await become(view, { online: true, live: "u2" });
    expect(markCacheFound).not.toHaveBeenCalled();
    expect(screen.getByTestId("finds").textContent).toBe("7");
  });
});

describe("a walk stored before walks knew their account", () => {
  /** Found offline in the version before, then the app is closed. */
  async function oldWalk(): Promise<void> {
    await foundOffline();
    delete (stored as { userId?: string }).userId;
  }

  it("goes on for the same person, with its finds", async () => {
    await oldWalk();
    const view = await reopen();
    await become(view, { online: true });
    await waitFor(() =>
      expect(screen.getByTestId("active").textContent).toBe("yes"),
    );
    expect(screen.getByTestId("log").textContent).toBe("found");
    expect((stored as { userId?: string }).userId).toBe("u1");
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledWith(7));
    expect(markCacheFound).toHaveBeenCalledTimes(1);
  });

  it("is never shown to, or sent for, someone else, and waits for its owner", async () => {
    await oldWalk();
    // The session ended while the app was closed; someone else signs in.
    mockUser = null;
    liveUser = null;
    let view = await reopen();
    await become(view, { online: true });
    await become(view, { user: "u2" });
    expect(screen.getByTestId("active").textContent).toBe("no");
    view = await reopen();
    expect(screen.getByTestId("active").textContent).toBe("no");

    // Their own walk doesn't throw it away either.
    fireEvent.click(screen.getByText("start"));
    await act(async () => fireEvent.click(screen.getByText("end")));
    expect(markCacheFound).not.toHaveBeenCalled();

    await become(view, { user: null });
    await become(view, { user: "u1" });
    await waitFor(() => expect(markCacheFound).toHaveBeenCalledWith(7));
    expect(screen.getByTestId("active").textContent).toBe("yes");
  });

  it("stays hidden until the server confirms its owner", async () => {
    await oldWalk();
    mockOnline = true;
    liveUser = "u2";
    await reopen();
    await act(async () => {});
    expect(screen.getByTestId("active").textContent).toBe("no");
    expect(markCacheFound).not.toHaveBeenCalled();
  });
});

const flush = () => act(async () => {});
const click = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));
const signalOf = (call: number) =>
  replanWalk.mock.calls[call]![1] as AbortSignal;

/** The next replan waits until the test answers it. */
function pendingReplan() {
  let resolve!: (plan: unknown) => void;
  let reject!: (err: unknown) => void;
  replanWalk.mockImplementationOnce(
    () =>
      new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      }),
  );
  return {
    answer: (plan: unknown) => resolve(plan),
    fail: () => act(async () => reject(new ApiError(500))),
  };
}

function fakeClock(): void {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });
}

/** A walk with its first plan; the clock moves only when a test says so. */
async function planned(plan = PLAN): Promise<View> {
  fakeClock();
  replanWalk.mockResolvedValue(plan);
  const view = renderProvider();
  await flush();
  await click("start");
  expect(screen.getByTestId("stops").textContent).toBe(
    String(plan.order.length),
  );
  expect(replanWalk).toHaveBeenCalledTimes(1);
  return view;
}

describe("one replan at a time (FR-T18)", () => {
  it("a Found right as a plan appears is sent once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    renderProvider();
    await flush();
    fireEvent.click(screen.getByText("start"));
    // The tap lands after the plan is drawn, before React runs the effects of
    // that drawing. Not through act(): that would run them first.
    await new Promise<void>((tapped) => {
      new MutationObserver((_, observer) => {
        if (screen.getByTestId("stops").textContent !== "1") return;
        observer.disconnect();
        vi.setSystemTime(Date.now() + 5);
        screen.getByText("found").click();
        tapped();
      }).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    await flush();
    expect(
      replanWalk.mock.calls.map(([i]) => (i as WalkReplanInput).visitedIds),
    ).toEqual([[], [7]]);
    expect(signalOf(1).aborted).toBe(false);
  });

  it("a Found during a replan replaces it", async () => {
    await planned();
    const old = pendingReplan();
    await click("replan");
    pendingReplan();
    // The old answer comes in just before the tap, and changes nothing.
    await act(async () => {
      old.answer({ ...PLAN, order: [] });
      fireEvent.click(screen.getByRole("button", { name: "found" }));
    });
    expect(replanWalk).toHaveBeenCalledTimes(3);
    expect(signalOf(1).aborted).toBe(true);
    expect(
      (replanWalk.mock.calls[2]![0] as WalkReplanInput).visitedIds,
    ).toEqual([7]);
    expect(screen.getByTestId("stops").textContent).toBe("1");
    expect(replanWalk).toHaveBeenCalledTimes(3);
  });

  it("an automatic replan that falls due during another follows when that one fails", async () => {
    await planned();
    const manual = pendingReplan();
    await click("replan");
    await act(async () => vi.advanceTimersByTime(4 * 60_000));
    expect(replanWalk).toHaveBeenCalledTimes(2);
    await manual.fail();
    expect(replanWalk).toHaveBeenCalledTimes(2);
    await pass(21);
    expect(replanWalk).toHaveBeenCalledTimes(3);
  });

  it("keeps replanning by itself after a replaced replan", async () => {
    await planned();
    pendingReplan();
    await click("replan");
    await click("found");
    expect(replanWalk).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTime(4 * 60_000));
    expect(replanWalk.mock.calls.length).toBeGreaterThan(3);
  });

  it("a walk started after ending one mid-replan gets its plan", async () => {
    await planned();
    pendingReplan();
    await click("replan");
    await click("end");
    expect(signalOf(1).aborted).toBe(true);
    await click("start");
    expect(replanWalk).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId("stops").textContent).toBe("1");
  });

  it("a replan lost with the connection is made up for once online", async () => {
    const view = await planned();
    const lost = pendingReplan();
    vi.advanceTimersByTime(1_000);
    await click("found");
    await become(view, { online: false });
    await lost.fail();
    expect(replanWalk).toHaveBeenCalledTimes(2);
    await become(view, { online: true });
    expect(replanWalk).toHaveBeenCalledTimes(3);
    expect(
      (replanWalk.mock.calls[2]![0] as WalkReplanInput).visitedIds,
    ).toEqual([7]);
  });

  it("signing out ends a running replan, and its failure leaves no message", async () => {
    const view = await planned();
    const old = pendingReplan();
    await click("replan");
    await become(view, { user: null });
    expect(screen.getByTestId("active").textContent).toBe("no");
    await old.fail();
    expect(screen.getByTestId("error").textContent).toBe("");
    expect(signalOf(1).aborted).toBe(true);
  });
});

/** How long the server takes to say no, and the steps the clock moves in. */
const STEP_MS = 250;

/** Let the clock run; everything that falls due happens on the way. */
async function pass(seconds: number): Promise<void> {
  for (let t = 0; t < seconds * 1000; t += STEP_MS)
    await act(async () => vi.advanceTimersByTime(STEP_MS));
}

describe("a failed replan waits before it is tried again (FR-T18)", () => {
  /** When each replan was sent, in seconds since `mark`. */
  let sentAt: number[];
  let mark: number;
  const failWith = (error: unknown) =>
    replanWalk.mockImplementation(
      () =>
        new Promise((_, reject) => {
          sentAt.push((Date.now() - mark) / 1000);
          setTimeout(() => reject(error), STEP_MS);
        }),
    );
  const recover = () =>
    replanWalk.mockImplementation(async () => {
      sentAt.push((Date.now() - mark) / 1000);
      return PLAN;
    });
  const seconds = () => sentAt.map(Math.floor);
  const lastInput = () => replanWalk.mock.calls.at(-1)![0] as WalkReplanInput;
  const text = (id: string) => screen.getByTestId(id).textContent;

  /** A new walk whose first plan fails with `error`. */
  async function unplanned(error: unknown): Promise<View> {
    fakeClock();
    mark = Date.now();
    failWith(error);
    const view = renderProvider();
    await flush();
    await click("start");
    await pass(1);
    return view;
  }

  /** A planned walk; the replan after Found fails with `error`. */
  async function foundFails(error: unknown): Promise<View> {
    const view = await planned();
    vi.advanceTimersByTime(1_000);
    mark = Date.now();
    failWith(error);
    await click("found");
    await pass(1);
    return view;
  }

  const LIMITED = "Replanning too often — try again in a minute.";
  const FAILED = "Couldn't replan — the last route still applies.";

  beforeEach(() => {
    sentAt = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.each([
    ["the first plan of a walk", unplanned],
    ["the replan after a Found", foundFails],
  ])("%s", (_, begin) => {
    it.each([
      ["server error", new ApiError(500), [0, 20, 60, 120, 181]],
      [
        "no connection",
        new TypeError("Failed to fetch"),
        [0, 20, 60, 120, 181],
      ],
      ["bad request", new ApiError(400), [0, 20, 60, 120, 181]],
      ["signed out", new ApiError(401), [0, 20, 60, 120, 181]],
      ["forbidden", new ApiError(403), [0, 20, 60, 120, 181]],
      ["rate limit", new ApiError(429), [0, 60, 120, 180]],
      ["rate limit for 90 s", new ApiError(429, 90), [0, 90, 180]],
      ["rate limit for a day", new ApiError(429, 86_400), [0, 180]],
      ["rate limit for 5 s", new ApiError(429, 5), [0, 60, 120, 180]],
    ])("keeps failing, %s: few requests in 200 s", async (_, error, times) => {
      await begin(error);
      await pass(199);
      expect(sentAt).toHaveLength(times.length);
      expect(seconds()).toEqual(times);
    });

    it("is made up for without a tap once the server recovers", async () => {
      await begin(new ApiError(500));
      recover();
      await pass(60);
      expect(seconds()).toEqual([0, 20]);
      expect(text("stops")).toBe("1");
      expect(text("error")).toBe("");
    });
  });

  it("starts from the shortest wait again after a success", async () => {
    await foundFails(new ApiError(500));
    await pass(30);
    expect(seconds()).toEqual([0, 20]);
    recover();
    await click("replan");
    mark = Date.now();
    sentAt = [];
    failWith(new ApiError(500));
    await pass(3 * 60 + 30);
    // Due when the plan is 3 minutes old; tried again after 20 s, not longer.
    expect(seconds()).toEqual([180, 200]);
  });

  it("a replan that a tap replaces is not a failure", async () => {
    await planned();
    pendingReplan();
    await click("replan");
    vi.advanceTimersByTime(1_000);
    mark = Date.now();
    failWith(new ApiError(500));
    await click("found");
    expect(text("error")).toBe("");
    await pass(30);
    // The shortest wait: this was the first failure.
    expect(seconds()).toEqual([0, 20]);
  });

  it("the clock set back during a wait: retried soon, not when it catches up", async () => {
    await unplanned(new ApiError(500));
    vi.setSystemTime(Date.now() - 3_600_000);
    // Noticed at the next tick (15 s); then the wait of 20 s.
    await pass(36);
    expect(sentAt).toHaveLength(2);
  });

  it("the clock set back during a rate limit: a tap is sent within a minute", async () => {
    await planned();
    mark = Date.now();
    failWith(new ApiError(429, 60));
    await click("replan");
    await pass(1);
    recover();
    vi.setSystemTime(Date.now() - 3_600_000);
    await click("found");
    await pass(50);
    expect(sentAt).toHaveLength(1);
    await pass(11);
    expect(sentAt).toHaveLength(2);
  });

  it("a rate limit is not the next account's", async () => {
    const view = await unplanned(new ApiError(429, 60));
    recover();
    await become(view, { user: null });
    await become(view, { user: "u2" });
    await click("start");
    expect(seconds()).toEqual([0, 1]);
    expect(text("error")).toBe("");
  });

  /** A planned walk; `tap` leaves nothing to replan for but itself, and fails. */
  async function tapFails(tap: string, error: unknown): Promise<View> {
    const view = await planned();
    mark = Date.now();
    failWith(error);
    await click(tap);
    await pass(1);
    return view;
  }

  it.each([
    ["replan", []],
    ["unlock", [7]],
    ["start-now", [7]],
  ])("a failed tap on %s is retried as it was", async (tap, previousOrder) => {
    await tapFails(tap, new ApiError(500));
    await pass(20);
    expect(seconds()).toEqual([0, 20]);
    recover();
    await pass(120);
    expect(seconds()).toEqual([0, 20, 60]);
    expect(lastInput().previousOrder).toEqual(previousOrder);
    expect(text("error")).toBe("");
  });

  it("a newer tap replaces the retry of a failed one", async () => {
    await tapFails("replan", new ApiError(500));
    recover();
    await pass(4);
    await click("found");
    await pass(120);
    expect(seconds()).toEqual([0, 5]);
    expect(lastInput().visitedIds).toEqual([7]);
  });

  it.each([
    [500, [0, 5]],
    [429, [0, 60]],
  ])(
    "a failed tap (%s) and a drop: sent once, back online",
    async (status, times) => {
      const view = await tapFails("replan", new ApiError(status));
      recover();
      await become(view, { online: false });
      await pass(4);
      await become(view, { online: true });
      await pass(120);
      expect(seconds()).toEqual(times);
    },
  );

  it("a failed tap is not retried while hidden", async () => {
    await tapFails("replan", new ApiError(500));
    recover();
    const visible = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    await pass(100);
    expect(seconds()).toEqual([0]);
    visible.mockReturnValue("visible");
    await pass(60);
    expect(sentAt).toHaveLength(2);
  });

  it("a failed tap ends with its walk", async () => {
    const view = await tapFails("replan", new ApiError(500));
    recover();
    // Signed out; the next account goes on with a walk of its own.
    const { userId: _, ...other } = stored as { userId: string };
    await become(view, { user: null });
    expect(text("active")).toBe("no");
    unowned = other;
    await become(view, { user: "u1" });
    await flush();
    expect(text("active")).toBe("yes");
    await pass(100);
    expect(seconds()).toEqual([0]);
  });

  it("a tap during the wait replans right away", async () => {
    await unplanned(new ApiError(500));
    await click("replan");
    await pass(1);
    expect(seconds()).toEqual([0, 1]);
    recover();
    await click("found");
    expect(seconds()).toEqual([0, 1, 2]);
    expect(lastInput().visitedIds).toEqual([7]);
    await pass(120);
    expect(seconds()).toEqual([0, 1, 2]);
  });

  it("taps during a rate limit are recorded, and sent as one request after it", async () => {
    await planned({ ...PLAN, order: [STOP, { ...STOP, cacheId: 9 }] });
    mark = Date.now();
    failWith(new ApiError(429, 60));
    await click("replan");
    await pass(10);
    recover();
    await click("found");
    expect(text("log")).toBe("found");
    expect(text("error")).toBe(LIMITED);
    await click("replan");
    await click("found");
    await pass(49);
    expect(seconds()).toEqual([0]);
    expect(text("error")).toBe(LIMITED);
    await pass(30);
    expect(seconds()).toEqual([0, 60]);
    expect(lastInput().visitedIds).toEqual([7]);
    // The Replan among the taps still plans from scratch.
    expect(lastInput().previousOrder).toEqual([]);
    expect(text("error")).toBe("");
  });

  it("a tap that leaves nothing else to replan for is sent after a rate limit too", async () => {
    await planned();
    mark = Date.now();
    failWith(new ApiError(429, 60));
    await click("replan");
    await pass(1);
    recover();
    await click("start-now");
    await pass(80);
    expect(seconds()).toEqual([0, 60]);
  });

  it("Go here next during a rate limit is sent once, after it", async () => {
    await planned();
    mark = Date.now();
    failWith(new ApiError(429, 60));
    await click("replan");
    await pass(5);
    recover();
    replanWalk.mockImplementation(async () => {
      sentAt.push((Date.now() - mark) / 1000);
      return { ...PLAN, order: [{ ...STOP, cacheId: 8 }, STOP] };
    });
    await click("go-here-next");
    await pass(80);
    expect(seconds()).toEqual([0, 60]);
    expect(lastInput().lockedNextId).toBe(8);
  });

  it("a rate limit met by the check of Go here next holds the replan back", async () => {
    await planned();
    mark = Date.now();
    failWith(new ApiError(429, 60));
    await click("go-here-next");
    await pass(50);
    expect(seconds()).toEqual([0]);
    expect(text("error")).toBe(LIMITED);
  });

  it("back online: replans once, right away", async () => {
    const view = await foundFails(new ApiError(500));
    await pass(30);
    expect(seconds()).toEqual([0, 20]);
    await become(view, { online: false });
    await pass(4);
    recover();
    await become(view, { online: true });
    await pass(100);
    expect(seconds()).toEqual([0, 20, 35]);
  });

  it("back online: a request from before the drop that fails late doesn't start a wait", async () => {
    const view = await planned();
    const lost = pendingReplan();
    vi.advanceTimersByTime(1_000);
    await click("found");
    await become(view, { online: false });
    await become(view, { online: true });
    expect(replanWalk).toHaveBeenCalledTimes(2);
    await lost.fail();
    expect(replanWalk).toHaveBeenCalledTimes(3);
  });

  it("back online during a rate limit: still waits for its end", async () => {
    const view = await foundFails(new ApiError(429, 60));
    recover();
    await become(view, { online: false });
    await pass(4);
    await become(view, { online: true });
    await pass(50);
    expect(seconds()).toEqual([0]);
    await pass(20);
    expect(seconds()).toEqual([0, 60]);
  });

  it("ending the walk stops the retries and leaves no timer behind", async () => {
    await unplanned(new ApiError(500));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await click("end");
    expect(vi.getTimerCount()).toBe(0);
    await pass(120);
    expect(seconds()).toEqual([0]);
  });

  it("closing the app leaves no timer behind", async () => {
    const view = await unplanned(new ApiError(500));
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a new walk doesn't wait for the failures of the one before", async () => {
    await unplanned(new ApiError(500));
    await pass(30);
    await click("end");
    await click("start");
    await pass(29);
    // At once, and then after the shortest wait.
    expect(seconds()).toEqual([0, 20, 31, 51]);
  });

  it("a new walk during a rate limit gets its plan after it, by itself", async () => {
    await unplanned(new ApiError(429, 60));
    await click("end");
    expect(text("error")).toBe("");
    recover();
    await click("start");
    expect(text("active")).toBe("yes");
    expect(text("error")).toBe(LIMITED);
    await pass(58);
    expect(seconds()).toEqual([0]);
    await pass(30);
    expect(seconds()).toEqual([0, 60]);
    expect(text("stops")).toBe("1");
  });

  it("nothing is retried while hidden; one check once visible again", async () => {
    await unplanned(new ApiError(500));
    const visible = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    await pass(120);
    expect(seconds()).toEqual([0]);
    recover();
    visible.mockReturnValue("visible");
    await pass(15);
    expect(sentAt).toHaveLength(2);
    await pass(60);
    expect(sentAt).toHaveLength(2);
  });

  it("says the last route still applies while it waits", async () => {
    await foundFails(new ApiError(500));
    expect(text("error")).toBe(FAILED);
    await pass(10);
    expect(text("error")).toBe(FAILED);
  });
});
