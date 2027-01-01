// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCacheStorage } from "../../lib/fake-cache-storage.js";
import {
  currentAccount,
  setCurrentAccount,
} from "../../lib/account-storage.js";
import { accountEpoch, markedAccount } from "../../lib/account-epoch.js";
import { sweepSharedBatches } from "../../lib/shared-files.js";
import {
  AUTH_ME_QUERY_KEY,
  AuthProvider,
  useAuth,
  type AuthContextValue,
} from "./AuthProvider.js";

/** Client state belongs to the signed-in account (FR-P6). */

// jsdom has no IndexedDB; e2e covers the real store.
let walk: { userId: string } | null = null;
const finds = new Map<string, number[]>();
vi.mock("../../lib/walk-store.js", () => ({
  loadWalk: async () => walk,
  clearWalk: async () => void (walk = null),
}));
vi.mock("../../lib/waiting-finds-store.js", () => ({
  removeWaitingFindsOf: async (id: string) => {
    // Takes a moment, as the real store does.
    await new Promise((resolve) => setTimeout(resolve, 5));
    finds.set(id, []);
  },
}));

const user = (n: number) => ({
  id: `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`,
  email: `user${n}@example.test`,
  displayName: `User ${n}`,
  isAdmin: false,
});
const ANNA = user(1);
const BEN = user(2);
const LAST_USER = "gctp:auth:last-user";
const OLD_SETTINGS = "gctp:planner-settings";
const settingsOf = (u: { id: string }) =>
  `gctp:account:${u.id}:planner-settings`;
const TOURS = ["tours"];

/** Who `/auth/me` answers; "down" when there is no connection. */
let session: typeof ANNA | null | "down";
let fake: ReturnType<typeof fakeCacheStorage>;
let auth: AuthContextValue;

function Probe() {
  auth = useAuth();
  return (
    <p data-testid="auth">
      {auth.status} {auth.user?.displayName}
    </p>
  );
}

function open() {
  const qc = new QueryClient();
  const view = render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <Probe />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { qc, ...view };
}

const shows = (text: string) =>
  waitFor(() =>
    expect(screen.getByTestId("auth").textContent?.trim()).toBe(text),
  );

async function storeAnswers(): Promise<void> {
  for (const name of ["auth-me", "saved-tours", "other"])
    await (await caches.open(name)).put("/x?account=1", new Response("x"));
}

beforeEach(() => {
  localStorage.clear();
  setCurrentAccount(null);
  fake = fakeCacheStorage();
  vi.stubGlobal("caches", fake.storage);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/logout") {
      session = null;
      return new Response(null, { status: 204 });
    }
    if (url === "/api/auth/login" || url === "/api/auth/register")
      session = String(init?.body).includes(ANNA.email) ? ANNA : BEN;
    // An answer takes a moment: React shows the state in between, as in reality.
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (session === "down") throw new TypeError("Failed to fetch");
    return session
      ? Response.json(session)
      : Response.json({ message: "no session" }, { status: 401 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AuthProvider account changes", () => {
  it("removes queries and stored answers at sign-out, and keeps the settings", async () => {
    session = ANNA;
    const { qc } = open();
    await shows("authenticated User 1");
    expect(currentAccount()).toBe(ANNA.id);
    qc.setQueryData(TOURS, ["a tour"]);
    localStorage.setItem(settingsOf(ANNA), "{}");
    localStorage.setItem(`gctp:account:${ANNA.id}:opened-tour-id`, '"t"');
    await storeAnswers();

    await act(() => auth.logout());
    await shows("unauthenticated");
    expect(currentAccount()).toBeNull();
    expect(qc.getQueryData(TOURS)).toBeUndefined();
    expect(fake.stores.has("auth-me")).toBe(false);
    expect(fake.stores.has("saved-tours")).toBe(false);
    expect(fake.stores.has("other")).toBe(true);
    expect(Object.keys(localStorage)).toEqual([settingsOf(ANNA)]);
  });

  it("doesn't send a change that waits for a connection as the next account", async () => {
    session = ANNA;
    const { qc } = open();
    await shows("authenticated User 1");
    const send = vi.fn(async () => {});
    onlineManager.setOnline(false);
    try {
      const change = qc.getMutationCache().build(qc, { mutationFn: send });
      void change.execute(undefined);
      await waitFor(() => expect(change.state.isPaused).toBe(true));
      await act(() => auth.logout());
      await act(() => auth.login({ email: BEN.email, password: "x" }));
      await shows("authenticated User 2");
    } finally {
      await act(async () => onlineManager.setOnline(true));
    }
    await act(() => qc.resumePausedMutations());
    expect(send).not.toHaveBeenCalled();
  });

  it("works as no account while the previous one's data is cleared", async () => {
    session = ANNA;
    open();
    await shows("authenticated User 1");
    const during: (string | null)[] = [];
    const remove = caches.delete.bind(caches);
    vi.spyOn(caches, "delete").mockImplementation((name) => {
      during.push(currentAccount());
      return remove(name);
    });
    await act(() => auth.login({ email: BEN.email, password: "x" }));
    await shows("authenticated User 2");
    expect(new Set(during)).toEqual(new Set([null]));
    expect(currentAccount()).toBe(BEN.id);
  });

  it.each([
    ["there is no connection", () => Promise.reject(new TypeError("offline"))],
    [
      "the server fails",
      async () => Response.json({ message: "failed" }, { status: 500 }),
    ],
  ])("a sign-out doesn't count when %s", async (_, answer) => {
    session = ANNA;
    const { qc } = open();
    await shows("authenticated User 1");
    qc.setQueryData(TOURS, ["a tour"]);
    await storeAnswers();
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url === "/api/auth/logout" ? answer() : others(url, init),
    );

    await act(() => expect(auth.logout()).rejects.toThrow());
    await shows("authenticated User 1");
    expect(currentAccount()).toBe(ANNA.id);
    expect(qc.getQueryData(TOURS)).toEqual(["a tour"]);
    expect(fake.stores.has("saved-tours")).toBe(true);
  });

  it("a sign-out whose answer got lost works at the next try", async () => {
    session = ANNA;
    open();
    await shows("authenticated User 1");
    const others = globalThis.fetch;
    let ended = false;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url !== "/api/auth/logout") return others(url, init);
      if (ended)
        return Response.json({ message: "no session" }, { status: 401 });
      ended = true;
      throw new TypeError("Failed to fetch");
    });

    await act(() => expect(auth.logout()).rejects.toThrow());
    await shows("authenticated User 1");
    await act(() => auth.logout());
    await shows("unauthenticated");
    expect(auth.sessionOver).toBeNull();
  });

  it("a second sign-out during the first asks the server once", async () => {
    session = ANNA;
    open();
    await shows("authenticated User 1");
    const others = globalThis.fetch;
    let requests = 0;
    let lose!: () => void;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url !== "/api/auth/logout") return others(url, init);
      requests += 1;
      await new Promise((_, reject) => {
        lose = () => reject(new TypeError("Failed to fetch"));
      });
    });

    await act(async () => {
      const both = Promise.allSettled([auth.logout(), auth.logout()]);
      lose();
      expect((await both).map((r) => r.status)).toEqual([
        "rejected",
        "rejected",
      ]);
    });
    expect(requests).toBe(1);

    // The next one is a new try.
    vi.stubGlobal("fetch", others);
    await act(() => auth.logout());
    await shows("unauthenticated");
  });

  it("opens each account with its own settings: one, another, the first", async () => {
    session = ANNA;
    open();
    await shows("authenticated User 1");
    localStorage.setItem(settingsOf(ANNA), "Anna's");
    await act(() => auth.logout());

    await act(() => auth.login({ email: BEN.email, password: "x" }));
    await shows("authenticated User 2");
    expect(currentAccount()).toBe(BEN.id);
    expect(localStorage.getItem(settingsOf(BEN))).toBeNull();
    await act(() => auth.logout());
    cleanup();

    session = ANNA;
    open();
    await shows("authenticated User 1");
    expect(currentAccount()).toBe(ANNA.id);
    expect(localStorage.getItem(settingsOf(ANNA))).toBe("Anna's");
  });

  it("compares accounts on a page load: same keeps the copies, different doesn't", async () => {
    session = ANNA;
    open();
    await shows("authenticated User 1");
    cleanup();
    await storeAnswers();

    open();
    await shows("authenticated User 1");
    expect(fake.stores.has("saved-tours")).toBe(true);
    cleanup();

    session = BEN;
    open();
    await shows("authenticated User 2");
    expect(currentAccount()).toBe(BEN.id);
    expect(fake.stores.has("saved-tours")).toBe(false);
  });

  it.each([
    ["the last user is signed in", ANNA, "authenticated User 1"],
    ["the last user's session has expired", null, "unauthenticated"],
    ["there is no connection", "down" as const, "authenticated User 1"],
    ["a different account is signed in", BEN, "authenticated User 2"],
  ])("gives older settings to the last user when %s", async (_, who, text) => {
    localStorage.setItem("gctp:auth:last-user", JSON.stringify(ANNA));
    localStorage.setItem(OLD_SETTINGS, "old");
    await (await caches.open("saved-tours")).put("/old", new Response("x"));
    session = who;
    open();
    await shows(text);
    expect(localStorage.getItem(settingsOf(ANNA))).toBe("old");
    expect(localStorage.getItem(settingsOf(BEN))).toBeNull();
    expect(localStorage.getItem(OLD_SETTINGS)).toBeNull();
    expect(fake.stores.get("saved-tours")?.size ?? 0).toBe(0);
  });

  it("removes older settings when no last user is known", async () => {
    localStorage.setItem(OLD_SETTINGS, "old");
    session = null;
    open();
    await shows("unauthenticated");
    expect(localStorage.length).toBe(0);
  });

  it("clears left-over stored answers when nobody is signed in", async () => {
    await storeAnswers();
    session = null;
    open();
    await shows("unauthenticated");
    expect(fake.stores.has("saved-tours")).toBe(false);
  });

  it("keeps the account and its data when the check fails", async () => {
    session = ANNA;
    open();
    await shows("authenticated User 1");
    cleanup();
    setCurrentAccount(null); // a new page
    await storeAnswers();
    session = "down";
    open();
    await shows("authenticated User 1");
    expect(currentAccount()).toBe(ANNA.id);
    expect(fake.stores.has("saved-tours")).toBe(true);
  });

  describe("when another tab changes the account", () => {
    /** What another tab leaves behind; `key` null is a cleared storage. */
    function otherTab(
      next: typeof ANNA | null,
      key: string | null = LAST_USER,
    ) {
      if (next) localStorage.setItem(LAST_USER, JSON.stringify(next));
      else if (key) localStorage.removeItem(LAST_USER);
      else localStorage.clear();
    }
    const tellThisTab = (key: string | null = LAST_USER) =>
      act(async () => {
        window.dispatchEvent(new StorageEvent("storage", { key }));
      });

    /** Anna's tab, with her tours in memory. */
    async function annasTab(check: "answers" | "fails") {
      localStorage.setItem(LAST_USER, JSON.stringify(ANNA));
      session = check === "fails" ? "down" : ANNA;
      const { qc } = open();
      await shows("authenticated User 1");
      expect(currentAccount()).toBe(ANNA.id);
      qc.setQueryData(TOURS, ["Anna's tour"]);
      return { qc, epoch: accountEpoch() };
    }

    it.each([
      ["failed and fails again", "fails", "down", BEN],
      ["failed and answers now", "fails", BEN, BEN],
      ["answered and fails now", "answers", "down", BEN],
      ["answered and answers again", "answers", BEN, BEN],
      ["failed and fails again, after a sign-out", "fails", "down", null],
      ["answered and fails now, after a sign-out", "answers", "down", null],
    ] as const)(
      "resets like any other change when the check %s",
      async (_, before, now, next) => {
        const { qc, epoch } = await annasTab(before);
        otherTab(next);
        session = now;
        await tellThisTab();
        await shows(next ? "authenticated User 2" : "unauthenticated");
        expect(currentAccount()).toBe(next?.id ?? null);
        expect(qc.getQueryData(TOURS)).toBeUndefined();
        expect(accountEpoch()).toBeGreaterThan(epoch);

        // The check works again: still the new account, and nothing else.
        const settled = accountEpoch();
        session = next;
        await act(() => qc.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY }));
        await shows(next ? "authenticated User 2" : "unauthenticated");
        expect(currentAccount()).toBe(next?.id ?? null);
        expect(qc.getQueryData(TOURS)).toBeUndefined();
        expect(accountEpoch()).toBe(settled);
      },
    );

    it("resets when the other tab emptied the storage", async () => {
      const { qc } = await annasTab("answers");
      otherTab(null, null);
      session = "down";
      await tellThisTab(null);
      await shows("unauthenticated");
      expect(qc.getQueryData(TOURS)).toBeUndefined();
    });

    it("resets when the page comes back from the back/forward cache", async () => {
      const { qc } = await annasTab("answers");
      otherTab(BEN);
      session = "down";
      await act(async () => {
        const event = new Event("pageshow");
        Object.assign(event, { persisted: true });
        window.dispatchEvent(event);
      });
      await shows("authenticated User 2");
      expect(qc.getQueryData(TOURS)).toBeUndefined();
    });

    it("asks again when the account changed during the check", async () => {
      const { qc } = await annasTab("answers");
      const answers = [ANNA, BEN];
      const realFetch = fetch;
      vi.stubGlobal("fetch", async (url: string) => {
        if (!url.startsWith("/api/auth/me")) return realFetch(url);
        const answer = answers.shift() ?? BEN;
        // The other tab signs in before this answer arrives.
        if (answer === ANNA) otherTab(BEN);
        return Response.json(answer);
      });
      await act(() => qc.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY }));
      await shows("authenticated User 2");
      expect(JSON.parse(localStorage.getItem(LAST_USER)!).id).toBe(BEN.id);
      expect(qc.getQueryData(TOURS)).toBeUndefined();
    });

    it("a refused call of the earlier session doesn't end the new one", async () => {
      const { qc } = await annasTab("answers");
      otherTab(BEN);
      session = BEN;
      await act(() => auth.sessionEnded());
      await shows("authenticated User 2");
      expect(JSON.parse(localStorage.getItem(LAST_USER)!).id).toBe(BEN.id);
      expect(qc.getQueryData(TOURS)).toBeUndefined();
    });
  });

  it.each(["stored", "not stored, the storage is unavailable"])(
    "a failed check alone signs nobody out (last user %s)",
    async (how) => {
      if (how !== "stored")
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
          throw new DOMException("full", "QuotaExceededError");
        });
      session = ANNA;
      const { qc } = open();
      await shows("authenticated User 1");
      qc.setQueryData(TOURS, ["Anna's tour"]);
      const epoch = accountEpoch();
      session = "down";
      for (let i = 0; i < 2; i++)
        await act(() => qc.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY }));
      await shows("authenticated User 1");
      expect(currentAccount()).toBe(ANNA.id);
      expect(qc.getQueryData(TOURS)).toBeDefined();
      expect(accountEpoch()).toBe(epoch);
    },
  );

  describe("a stored answer of the service worker", () => {
    /** `/auth/me` gives Anna's stored answer; the live check gives `live`. */
    function storedAnna(live: () => Promise<Response>) {
      localStorage.setItem(LAST_USER, JSON.stringify(ANNA));
      const asked: string[] = [];
      vi.stubGlobal("fetch", async (url: string) => {
        asked.push(url);
        if (url === "/api/auth/me/") return live();
        return Response.json(ANNA, { headers: { "X-Gctp-Stored": "1" } });
      });
      return asked;
    }

    it("opens the last user, and switches when the server answers", async () => {
      let answer = (_: Response) => {};
      storedAnna(() => new Promise((resolve) => (answer = resolve)));
      const { qc } = open();
      await shows("authenticated User 1");
      qc.setQueryData(TOURS, ["Anna's tour"]);
      await act(async () => answer(Response.json(BEN)));
      await shows("authenticated User 2");
      expect(currentAccount()).toBe(BEN.id);
      expect(qc.getQueryData(TOURS)).toBeUndefined();
    });

    it("keeps asking without an answer, less and less often", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        let up = false;
        const asked = storedAnna(async () => {
          if (!up) throw new TypeError("Failed to fetch");
          return Response.json(BEN);
        });
        open();
        await shows("authenticated User 1");
        await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
        await shows("authenticated User 1");
        expect(asked.length).toBeGreaterThan(3);
        expect(asked.length).toBeLessThan(18);
        up = true;
        await act(() => vi.advanceTimersByTimeAsync(61_000));
        await shows("authenticated User 2");
        const before = asked.length;
        await act(() => vi.advanceTimersByTimeAsync(4 * 60_000));
        expect(asked.length).toBe(before);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("a check without an answer", () => {
    /** The live checks: the first gives nothing, until it is given up. */
    function firstCheckHangs(): number[] {
      localStorage.setItem(LAST_USER, JSON.stringify(ANNA));
      const asked: number[] = [];
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
        if (url !== "/api/auth/me/")
          return Promise.resolve(
            Response.json(ANNA, { headers: { "X-Gctp-Stored": "1" } }),
          );
        asked.push(Date.now());
        if (asked.length > 1) return Promise.resolve(Response.json(BEN));
        return new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Timed out", "TimeoutError")),
          ),
        );
      });
      // The real one doesn't follow the fake clock.
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const given = new AbortController();
        setTimeout(() => given.abort(), ms);
        return given.signal;
      });
      return asked;
    }

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    });

    it("is given up after 15 s, and asked again", async () => {
      const asked = firstCheckHangs();
      open();
      await shows("authenticated User 1");
      await act(() => vi.advanceTimersByTimeAsync(14_000));
      expect(asked).toHaveLength(1);
      await act(() => vi.advanceTimersByTimeAsync(8_000));
      expect(asked).toHaveLength(2);
      await shows("authenticated User 2");
    });

    it("isn't asked again while the page is hidden", async () => {
      const asked = firstCheckHangs();
      open();
      await shows("authenticated User 1");
      focusManager.setFocused(false);
      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(asked).toHaveLength(1);
      await act(async () => focusManager.setFocused(true));
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      await shows("authenticated User 2");
    });
  });

  describe("a shared file that waits for its review", () => {
    const share = async (u: { id: string }) =>
      (await caches.open("shared-files")).put(
        `/_shared/${u.id}/0/a.gpx`,
        new Response("", {
          headers: {
            "X-Gctp-Account": u.id,
            "X-Gctp-Shared-At": String(Date.now()),
          },
        }),
      );
    const waiting = () =>
      [...(fake.stores.get("shared-files")?.keys() ?? [])].map(
        (url) => new URL(url).pathname.split("/")[2],
      );

    it("goes when the server says that the session is over, and other tabs hear it first", async () => {
      session = ANNA;
      open();
      await shows("authenticated User 1");
      await share(ANNA);
      session = null;
      const told = vi.spyOn(Storage.prototype, "setItem");
      const removed = vi.spyOn(Storage.prototype, "removeItem");
      await act(() => auth.sessionEnded());
      await shows("unauthenticated");
      expect(waiting()).toEqual([]);
      expect(auth.sessionOver).toBe("share");
      const note = told.mock.calls.findIndex(
        ([key, value]) => key === "gctp:auth:session-over" && value === "share",
      );
      const ended = removed.mock.calls.findIndex(([key]) => key === LAST_USER);
      expect(told.mock.invocationCallOrder[note]).toBeLessThan(
        removed.mock.invocationCallOrder[ended]!,
      );
      expect(localStorage.getItem("gctp:auth:session-over")).toBeNull();

      await act(() => auth.login({ email: BEN.email, password: "x" }));
      await shows("authenticated User 2");
      expect(auth.sessionOver).toBeNull();
    });

    it("goes at a sign-out, which needs no message", async () => {
      session = ANNA;
      open();
      await shows("authenticated User 1");
      await share(ANNA);
      await act(() => auth.logout());
      await shows("unauthenticated");
      expect(waiting()).toEqual([]);
      expect(auth.sessionOver).toBeNull();
    });

    it("goes when another account arrives, and stays for its own at a page load", async () => {
      localStorage.setItem(LAST_USER, JSON.stringify(ANNA));
      await share(ANNA);
      session = ANNA;
      open();
      await shows("authenticated User 1");
      expect(waiting()).toEqual([ANNA.id]);
      cleanup();
      session = BEN;
      open();
      await shows("authenticated User 2");
      expect(waiting()).toEqual([]);
    });
  });

  describe("the end of a session (FR-P7)", () => {
    it("is told once, not when nobody was signed in", async () => {
      session = ANNA;
      const { qc } = open();
      await shows("authenticated User 1");
      session = null;
      await act(() => auth.sessionEnded());
      await shows("unauthenticated");
      expect(auth.sessionOver).toBe("ended");
      act(() => auth.sessionOverSeen());
      await act(() => qc.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY }));
      await act(() => auth.sessionEnded());
      expect(auth.sessionOver).toBeNull();
    });

    it.each([
      "a call is refused",
      "the check is refused",
      "another tab says that the session ended",
    ])("isn't told at a sign-out while %s", async (meanwhile) => {
      session = ANNA;
      const { qc } = open();
      await shows("authenticated User 1");
      const answer = globalThis.fetch;
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        const res = await answer(url, init);
        // The session is over at once, but the answer takes a while.
        if (url === "/api/auth/logout")
          await new Promise((resolve) => setTimeout(resolve, 100));
        return res;
      });
      await act(async () => {
        const out = auth.logout();
        if (meanwhile === "a call is refused") await auth.sessionEnded();
        else if (meanwhile === "the check is refused")
          await qc.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY });
        else {
          localStorage.removeItem(LAST_USER);
          for (const [key, newValue] of [
            ["gctp:auth:session-over", "ended"],
            [LAST_USER, null],
          ] as const)
            window.dispatchEvent(
              new StorageEvent("storage", { key, newValue }),
            );
        }
        await out;
      });
      await shows("unauthenticated");
      expect(auth.sessionOver).toBeNull();
      // The check that follows must not end in the next test.
      await waitFor(() => expect(qc.isFetching()).toBe(0));
    });

    it("a sign-out after it still signs out", async () => {
      session = ANNA;
      open();
      await shows("authenticated User 1");
      vi.stubGlobal("fetch", async () =>
        Response.json({ message: "no session" }, { status: 401 }),
      );
      await act(() => auth.logout());
      await shows("unauthenticated");
      expect(auth.sessionOver).toBeNull();
    });
  });

  describe("when the browser's storage", () => {
    // The times of account changes are remembered, so each test starts after
    // the ones before it, which move their clocks ahead by minutes.
    let start = Date.now();
    beforeEach(() => {
      start += 60 * 60_000;
      vi.useFakeTimers({ now: start });
    });
    afterEach(() => void vi.useRealTimers());
    const showsIn = async (ms: number, what: string) => {
      await act(() => vi.advanceTimersByTimeAsync(ms));
      expect(screen.getByTestId("auth").textContent?.trim()).toBe(what);
    };
    const refuse = () => Promise.reject(new Error("storage refused"));
    const hang = () => new Promise<never>(() => {});
    it.each([
      ["refuses", refuse],
      ["never answers", hang],
    ])(
      "%s, the page still opens and the session still ends",
      async (_, answer) => {
        vi.stubGlobal("caches", {
          open: answer,
          match: answer,
          delete: answer,
          keys: answer,
        });
        session = null;
        open();
        await showsIn(7000, "unauthenticated");
        void auth.login({ email: BEN.email, password: "x" });
        await showsIn(4000, "authenticated User 2");
        session = null;
        void auth.sessionEnded();
        await showsIn(4000, "unauthenticated");
      },
    );

    it.each([
      ["the same person", ANNA],
      ["another person", BEN],
    ])(
      "stands still at a sign-out, it doesn't touch what %s does after signing in",
      async (_, next) => {
        const share = (u: { id: string }, id: string) =>
          fake.stores.get("shared-files")!.set(
            `https://app.test/_shared/${id}/0/a.gpx`,
            new Response("", {
              headers: {
                "X-Gctp-Account": u.id,
                "X-Gctp-Shared-At": String(Date.now()),
              },
            }),
          );
        session = ANNA;
        open();
        await showsIn(100, "authenticated User 1");
        await caches.open("shared-files");
        share(ANNA, "old");
        await vi.advanceTimersByTimeAsync(1000);

        let goOn = () => {};
        const still = new Promise<void>((resolve) => (goOn = resolve));
        const storage = fake.storage;
        const later =
          (name: "open" | "match" | "delete" | "keys") =>
          async (...args: never[]) => {
            await still;
            return (storage[name] as (...a: never[]) => unknown)(...args);
          };
        vi.stubGlobal("caches", {
          open: later("open"),
          match: later("match"),
          delete: later("delete"),
          keys: later("keys"),
        });
        void auth.logout();
        await showsIn(4000, "unauthenticated");
        void auth.login({ email: next.email, password: "x" });
        await showsIn(4000, `authenticated ${next.displayName}`);
        share(next, "new");
        const offered = sweepSharedBatches();
        goOn();
        await act(() => vi.advanceTimersByTimeAsync(1000));

        expect((await offered).map((b) => b.id)).toEqual(["new"]);
        expect([...fake.stores.get("shared-files")!.keys()]).toEqual([
          "https://app.test/_shared/new/0/a.gpx",
        ]);
        expect(await markedAccount()).toBe(next.id);
      },
    );
  });

  describe("when an account is deleted", () => {
    async function bensTab() {
      session = BEN;
      open();
      await shows("authenticated User 2");
      localStorage.setItem(settingsOf(ANNA), "Anna's");
      localStorage.setItem(settingsOf(BEN), "Ben's");
      localStorage.setItem("gctp:reticle-hint-seen", "true");
      for (const u of [ANNA, BEN])
        await (
          await caches.open("shared-files")
        ).put(
          `/_shared/${u.id}/0/a.gpx`,
          new Response("x", {
            headers: {
              "X-Gctp-Account": u.id,
              "X-Gctp-Shared-At": String(Date.now()),
            },
          }),
        );
      walk = { userId: BEN.id };
      finds.set(ANNA.id, [1]).set(BEN.id, [2, 3]);
    }
    async function onlyBensIsGone() {
      await shows("unauthenticated");
      await waitFor(() => expect(finds.get(BEN.id)).toEqual([]));
      expect(finds.get(ANNA.id)).toEqual([1]);
      expect(walk).toBeNull();
      expect(Object.keys(localStorage).sort()).toEqual([
        settingsOf(ANNA),
        "gctp:reticle-hint-seen",
      ]);
      // Files wait only while their account is signed in.
      expect(fake.stores.get("shared-files")!.size).toBe(0);
      // There is no session to sign in to again, and Anna's file isn't Ben's.
      expect(auth.sessionOver).toBeNull();
    }

    it("removes that account's data and keeps the other's", async () => {
      await bensTab();
      session = null;
      await act(() => auth.accountDeleted());
      await onlyBensIsGone();
    });

    it("is signed out only when that account's data is gone", async () => {
      await bensTab();
      const left: number[] = [];
      const watch = new MutationObserver(() => {
        if (document.body.textContent?.includes("unauthenticated"))
          left.push(finds.get(BEN.id)!.length);
      });
      watch.observe(document.body, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      // Without `act`, which holds back what the page shows until the end.
      await auth.accountDeleted();
      await shows("unauthenticated");
      watch.disconnect();
      expect(left[0]).toBe(0);
    });

    it.each(["at once", "at the next visit"])(
      "tells the other tabs, %s",
      async (when) => {
        await bensTab();
        const told = vi.spyOn(Storage.prototype, "setItem");
        if (when === "at once") await act(() => auth.accountDeleted());
        else {
          cleanup();
          await noted(BEN.id);
          session = null;
          open();
        }
        await shows("unauthenticated");
        expect(told).toHaveBeenCalledWith("gctp:auth:deleted", BEN.id);
        // Removed again: a next deletion is a change too.
        expect(localStorage.getItem("gctp:auth:deleted")).toBeNull();
      },
    );

    it("was gone already: the message can be read, and the next visit ends its session and removes its data", async () => {
      await bensTab();
      await act(() => auth.accountMissing());
      // Without its session the page would go to the sign-in page at once.
      expect(session).toBe(BEN);
      await shows("authenticated User 2");
      cleanup();
      open();
      await onlyBensIsGone();
      expect(session).toBeNull();
    });

    it.each([
      ["another account has the session", ANNA],
      ["nobody has a session", null],
      ["there is no answer", "down" as const],
    ])("does nothing about a missing account when %s", async (_, now) => {
      await bensTab();
      session = now;
      await act(() => auth.accountMissing());
      expect(session).toBe(now);
      expect(fake.stores.get("deleted-accounts")?.size ?? 0).toBe(0);
      expect(finds.get(BEN.id)).toEqual([2, 3]);
      expect(localStorage.getItem(settingsOf(BEN))).toBe("Ben's");
    });

    it("keeps a walk of another account", async () => {
      await bensTab();
      walk = { userId: ANNA.id };
      await act(() => auth.accountDeleted());
      expect(walk).toEqual({ userId: ANNA.id });
    });

    const noted = (id: string) =>
      caches
        .open("deleted-accounts")
        .then((c) => c.put(`/_account/deleted/${id}`, new Response()));

    it("removes it at the next visit when the page missed the answer", async () => {
      await bensTab();
      cleanup();
      await noted(BEN.id);
      session = null;
      open();
      await onlyBensIsGone();
      expect([...fake.stores.get("deleted-accounts")!.keys()]).toEqual([]);
    });

    it("and leaves the account that is signed in by then alone", async () => {
      await bensTab();
      cleanup();
      await noted(BEN.id);
      localStorage.setItem(LAST_USER, JSON.stringify(ANNA));
      session = "down";
      open();
      await shows("authenticated User 1");
      expect(finds.get(BEN.id)).toEqual([]);
      expect(finds.get(ANNA.id)).toEqual([1]);
      expect(localStorage.getItem(settingsOf(ANNA))).toBe("Anna's");
    });

    it("doesn't open as that account again, not even without an answer", async () => {
      await bensTab();
      cleanup();
      await noted(BEN.id);
      session = "down";
      open();
      await shows("unauthenticated");
      expect(finds.get(BEN.id)).toEqual([]);
    });

    it("another open tab doesn't leave it behind either", async () => {
      await bensTab();
      session = "down";
      localStorage.removeItem(LAST_USER);
      await act(async () => {
        window.dispatchEvent(new StorageEvent("storage", { key: LAST_USER }));
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: "gctp:auth:deleted",
            newValue: BEN.id,
          }),
        );
      });
      await onlyBensIsGone();
    });
  });
});
