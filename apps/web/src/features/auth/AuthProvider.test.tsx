// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCacheStorage } from "../../lib/fake-cache-storage.js";
import {
  currentAccount,
  setCurrentAccount,
} from "../../lib/account-storage.js";
import { accountEpoch } from "../../lib/account-epoch.js";
import { wipeLocalData } from "../../lib/local-data.js";
import {
  AUTH_ME_QUERY_KEY,
  AuthProvider,
  useAuth,
  type AuthContextValue,
} from "./AuthProvider.js";

/** Client state belongs to the signed-in account (FR-P6). */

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
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/auth/logout") {
      session = null;
      return new Response(null, { status: 204 });
    }
    if (url === "/api/auth/login") session = BEN;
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
        if (url !== "/api/auth/me") return realFetch(url);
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

  it("leaves nothing in the browser after the account is deleted", async () => {
    session = ANNA;
    open();
    await shows("authenticated User 1");
    localStorage.setItem(settingsOf(ANNA), "{}");
    // The next call is refused while the browser is being wiped.
    const ended = act(() => auth.sessionEnded());
    await wipeLocalData();
    await ended;
    expect(localStorage.length).toBe(0);
  });
});
