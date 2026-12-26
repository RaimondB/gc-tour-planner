// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { tellServiceWorker } from "./lib/local-data.js";
import { fakeCacheStorage } from "./lib/fake-cache-storage.js";

/**
 * Sharing a file needs sign-in (FR-I21): the pages, their guards and the auth
 * context together. What the service worker does is in share-target-sw.test.ts,
 * and `check:pwa-account` runs both in a browser.
 */

vi.mock("./App.js", () => ({ default: () => <p>The map</p> }));
vi.mock("./features/landing/LandingPage.js", () => ({
  LandingPage: () => <p>Welcome page</p>,
}));
vi.mock("./features/privacy/PrivacyNotice.js", () => ({
  PrivacyNotice: () => null,
}));
vi.mock("./features/tours/SharedTourPage.js", () => ({
  SharedTourPage: () => null,
}));
vi.mock("./features/walk/walk-store.js", () => ({
  loadWalk: async () => null,
  loadUnsentFinds: async () => [],
}));

const MESSAGE = "Sign in, then share the file again.";
const user = (id: string) => ({
  id: `${id.repeat(8)}-1111-4111-8111-111111111111`,
  email: `user${id}@example.test`,
  displayName: `User ${id}`,
  isAdmin: false,
});
const ANNA = user("1");
const BEN = user("2");

/** Who the server says is signed in; "down" without a connection. */
let session: typeof ANNA | null | "down";
/** The service worker's stored answer, which opens the page first. */
let storedAnswer: typeof ANNA | null;
let fake: ReturnType<typeof fakeCacheStorage>;

const waiting = () =>
  [...(fake.stores.get("shared-files")?.keys() ?? [])].map(
    (url) => new URL(url).pathname.split("/")[2],
  );

/** What the service worker leaves after a share while `u` is signed in. */
async function shareAs(u: typeof ANNA, id: string): Promise<void> {
  localStorage.setItem("gctp:auth:last-user", JSON.stringify(u));
  await tellServiceWorker(u.id);
  await (
    await caches.open("shared-files")
  ).put(
    `/_shared/${id}/0/a.gpx`,
    new Response("", {
      headers: {
        "X-Gctp-Account": u.id,
        "X-Gctp-Shared-At": String(Date.now()),
      },
    }),
  );
}

/** A page load: the modules, and with them the router, start again. */
async function load(path: string): Promise<void> {
  cleanup();
  vi.resetModules();
  window.history.replaceState(null, "", path);
  const { AppRouter } = await import("./AppRouter.js");
  const { AuthProvider } = await import("./features/auth/AuthProvider.js");
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <AppRouter />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

async function signIn(u: typeof ANNA): Promise<void> {
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: u.email },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "a long passphrase 42" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText("The map");
}

// The first load reads all pages from disk: not on a test's time.
beforeAll(() => import("./AppRouter.js"), 60_000);

beforeEach(() => {
  localStorage.clear();
  storedAnswer = null;
  fake = fakeCacheStorage();
  vi.stubGlobal("caches", fake.storage);
  vi.stubGlobal("scrollTo", () => {});
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/login")
      session = String(init?.body).includes(ANNA.email) ? ANNA : BEN;
    if (url === "/api/auth/me" && storedAnswer)
      return Response.json(storedAnswer, { headers: { "X-Gctp-Stored": "1" } });
    // Time for the page to show what a stored answer opened.
    await new Promise((resolve) => setTimeout(resolve, 50));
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

describe("sharing a file while signed out", () => {
  it("opens the sign-in page with the message, and after that the map without it", async () => {
    session = null;
    await load("/?share=failed");
    await screen.findByText(MESSAGE);
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();

    // Reloading the page keeps the message.
    await load(window.location.pathname + window.location.search);
    await screen.findByText(MESSAGE);

    await signIn(ANNA);
    expect(screen.queryByText(MESSAGE)).toBeNull();
    expect(window.location.search).toBe("");

    // Going back leads to the map, not to the message.
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    await screen.findByText("The map");
    expect(screen.queryByText(MESSAGE)).toBeNull();
  });

  it("opens the usual pages without the message when nothing was shared", async () => {
    session = null;
    await load("/");
    await screen.findByText("Welcome page");
    await load("/login");
    await screen.findByRole("heading", { name: "Sign in" });
    expect(screen.queryByText(MESSAGE)).toBeNull();
  });

  it("without a connection too", async () => {
    session = "down";
    await load("/?share=failed");
    await screen.findByText(MESSAGE);
  });
});

describe("sharing a file after the session expired", () => {
  it("removes the file and asks to share it again", async () => {
    await shareAs(ANNA, "a");
    session = null;
    await load("/?share=a");
    await screen.findByText(MESSAGE);
    expect(waiting()).toEqual([]);
    await signIn(BEN);
    expect(screen.queryByText(MESSAGE)).toBeNull();
  });

  it("also when a stored answer opened the map first", async () => {
    await shareAs(ANNA, "a");
    storedAnswer = ANNA;
    session = null;
    await load("/?share=a");
    await screen.findByText("The map");
    // The review takes the address away, as SharedImportDialog does.
    const { router } = await import("./router.js");
    await act(() => router.navigate({ to: "/", search: {}, replace: true }));
    await screen.findByText(MESSAGE);
    expect(waiting()).toEqual([]);
  });

  it("without an answer from the server the last user is still signed in", async () => {
    await shareAs(ANNA, "a");
    session = "down";
    await load("/?share=a");
    await screen.findByText("The map");
    expect(waiting()).toEqual(["a"]);
  });
});
