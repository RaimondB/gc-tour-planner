// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCacheStorage } from "../../lib/fake-cache-storage.js";
import { wipeLocalData } from "../../lib/local-data.js";
import {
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
const SETTINGS = "gctp:planner-settings";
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
    await (await caches.open(name)).put("/x", new Response("x"));
}

beforeEach(() => {
  localStorage.clear();
  fake = fakeCacheStorage();
  vi.stubGlobal("caches", fake.storage);
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/auth/logout") {
      session = null;
      return new Response(null, { status: 204 });
    }
    if (url === "/api/auth/login") session = BEN;
    if (session === "down") throw new TypeError("Failed to fetch");
    return session
      ? Response.json(session)
      : Response.json({ message: "no session" }, { status: 401 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AuthProvider account changes", () => {
  it("removes queries and stored answers at sign-out, and keeps the settings", async () => {
    session = ANNA;
    const { qc } = open();
    await shows("authenticated User 1");
    qc.setQueryData(TOURS, ["a tour"]);
    localStorage.setItem(SETTINGS, "{}");
    await storeAnswers();

    await act(() => auth.logout());
    await shows("unauthenticated");
    expect(qc.getQueryData(TOURS)).toBeUndefined();
    expect(fake.stores.has("auth-me")).toBe(false);
    expect(fake.stores.has("saved-tours")).toBe(false);
    expect(fake.stores.has("other")).toBe(true);
    expect(localStorage.getItem(SETTINGS)).toBe("{}");
    expect(localStorage.getItem("gctp:auth:last-user")).toBeNull();
  });

  it("clears the settings before a different account becomes visible", async () => {
    session = ANNA;
    open();
    await shows("authenticated User 1");
    localStorage.setItem(SETTINGS, "{}");
    localStorage.setItem("gctp:map-overlay", "density");
    await act(() => auth.logout());

    await act(() => auth.login({ email: BEN.email, password: "x" }));
    await shows("authenticated User 2");
    expect(localStorage.getItem(SETTINGS)).toBeNull();
    expect(localStorage.getItem("gctp:map-overlay")).toBe("density");
  });

  it("compares accounts on a page load: same stays, different starts empty", async () => {
    session = ANNA;
    open();
    await shows("authenticated User 1");
    cleanup();
    localStorage.setItem(SETTINGS, "{}");
    await storeAnswers();

    open();
    await shows("authenticated User 1");
    expect(localStorage.getItem(SETTINGS)).toBe("{}");
    expect(fake.stores.has("saved-tours")).toBe(true);
    cleanup();

    session = BEN;
    open();
    await shows("authenticated User 2");
    expect(localStorage.getItem(SETTINGS)).toBeNull();
    expect(fake.stores.has("saved-tours")).toBe(false);
  });

  it("knows the account of settings stored before it was recorded", async () => {
    localStorage.setItem("gctp:auth:last-user", JSON.stringify(ANNA));
    localStorage.setItem(SETTINGS, "{}");
    session = ANNA;
    open();
    await shows("authenticated User 1");
    expect(localStorage.getItem(SETTINGS)).toBe("{}");
  });

  it("doesn't hand settings of an unknown account to whoever signs in", async () => {
    localStorage.setItem(SETTINGS, "{}");
    session = null;
    open();
    await shows("unauthenticated");
    await act(() => auth.login({ email: BEN.email, password: "x" }));
    await shows("authenticated User 2");
    expect(localStorage.getItem(SETTINGS)).toBeNull();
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
    await storeAnswers();
    session = "down";
    open();
    await shows("authenticated User 1");
    expect(fake.stores.has("saved-tours")).toBe(true);
  });

  it("leaves nothing in the browser after the account is deleted", async () => {
    session = ANNA;
    open();
    await shows("authenticated User 1");
    localStorage.setItem(SETTINGS, "{}");
    expect(JSON.stringify({ ...localStorage })).toContain(ANNA.id);
    // The next call is refused while the browser is being wiped.
    const ended = act(() => auth.sessionEnded());
    await wipeLocalData();
    await ended;
    expect(JSON.stringify({ ...localStorage })).not.toContain(ANNA.id);
    expect(localStorage.getItem(SETTINGS)).toBeNull();
  });
});
