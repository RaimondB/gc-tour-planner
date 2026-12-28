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
 * Where a signed-out person goes, and what the sign-in page then says: after a
 * share (FR-I21) and after a session has ended (FR-P7). The pages, their guards
 * and the auth context together. For a share, what the service worker does is in
 * share-target-sw.test.ts, and `check:pwa-account` runs both in a browser.
 */

vi.mock("./App.js", async () => {
  const { useAlJob } = await import("./features/data/use-al-job.js");
  return {
    default: function App() {
      const { follow } = useAlJob("sync");
      return (
        <>
          <p>The map</p>
          <button
            type="button"
            onClick={() =>
              void import("./lib/api.js").then((api) =>
                api.listTours().catch(() => {}),
              )
            }
          >
            Ask the server
          </button>
          <button type="button" onClick={() => follow("job-1")}>
            Update the labs
          </button>
        </>
      );
    },
  };
});
vi.mock("./features/landing/LandingPage.js", () => ({
  LandingPage: () => <p>Welcome page</p>,
}));
vi.mock("./features/privacy/PrivacyNotice.js", () => ({
  PrivacyNotice: () => null,
}));
vi.mock("./features/shared-tour/SharedTourPage.js", () => ({
  SharedTourPage: () => null,
}));
vi.mock("./lib/walk-store.js", () => ({
  loadWalk: async () => null,
}));

const MESSAGE = "Sign in, then share the file again.";
const ENDED = "You've been signed out. Sign in to continue.";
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
/** What the server was asked for. */
let asked: string[];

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

/** Another tab signed out, or said something before that. */
async function otherTab(changes: [string, string | null][]): Promise<void> {
  localStorage.removeItem("gctp:auth:last-user");
  await act(async () => {
    for (const [key, newValue] of changes)
      window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
  });
}

// The first load reads all pages from disk: not on a test's time.
beforeAll(() => import("./AppRouter.js"), 60_000);

beforeEach(() => {
  localStorage.clear();
  storedAnswer = null;
  fake = fakeCacheStorage();
  vi.stubGlobal("caches", fake.storage);
  vi.stubGlobal("scrollTo", () => {});
  asked = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push(url);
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

it("follows an Adventure Lab update on every page, not only on the map", async () => {
  session = ANNA;
  await load("/");
  await screen.findByText("The map");
  fireEvent.click(screen.getByRole("button", { name: "Update the labs" }));
  const { router } = await import("./router.js");
  await act(() => router.navigate({ to: "/privacy" }));
  expect(screen.queryByText("The map")).toBeNull();
  asked = [];
  // It is asked for every 1.5 s.
  await waitFor(
    () => expect(asked.some((url) => url.endsWith("/sync/job-1"))).toBe(true),
    { timeout: 4_000 },
  );
});

describe("sharing a file while signed out", () => {
  it("opens the sign-in page with the message, and after that the map without it", async () => {
    session = null;
    await load("/?share=failed");
    await screen.findByText(MESSAGE);
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
    const described = screen
      .getByLabelText("Email")
      .getAttribute("aria-describedby");
    expect(document.getElementById(described!)?.textContent).toBe(MESSAGE);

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
    // Never signed in here: nothing has ended.
    await load("/tours");
    await screen.findByRole("heading", { name: "Sign in" });
    expect(screen.queryByText(ENDED)).toBeNull();
  });

  it("without a connection too", async () => {
    session = "down";
    await load("/?share=failed");
    await screen.findByText(MESSAGE);
  });
});

describe("after a Google sign-in that wasn't completed", () => {
  const FAILED = "Google sign-in wasn't completed. Please try again.";

  it("says so in place of the other messages, until the next sign-in", async () => {
    session = null;
    await load("/login?google=failed&share=again&session=ended");
    expect((await screen.findByRole("alert")).textContent).toBe(FAILED);
    expect(screen.queryByText(MESSAGE)).toBeNull();
    expect(screen.queryByText(ENDED)).toBeNull();
    expect(
      screen.getByLabelText("Email").getAttribute("aria-describedby"),
    ).toBe(screen.getByRole("alert").id);

    await signIn(ANNA);
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    await screen.findByText("The map");
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it("leads to the map when someone is signed in", async () => {
    session = ANNA;
    await load("/login?google=failed");
    await screen.findByText("The map");
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it("knows only that one value", async () => {
    session = null;
    await load("/login?google=anything%20else");
    await screen.findByRole("heading", { name: "Sign in" });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("after a session has ended", () => {
  beforeEach(() =>
    localStorage.setItem("gctp:auth:last-user", JSON.stringify(ANNA)),
  );

  it.each(["/", "/tours", "/account"])(
    "%s leads to the sign-in page, which says so until the next sign-in",
    async (path) => {
      session = null;
      await load(path);
      await screen.findByText(ENDED);
      expect(window.location.pathname).toBe("/login");
      const described = screen
        .getByLabelText("Email")
        .getAttribute("aria-describedby");
      expect(document.getElementById(described!)?.textContent).toBe(ENDED);

      await load(window.location.pathname + window.location.search);
      await screen.findByText(ENDED);

      await signIn(ANNA);
      expect(window.location.pathname + window.location.search).toBe("/");
      act(() => window.history.back());
      await waitFor(() => expect(window.location.pathname).toBe("/"));
      await screen.findByText("The map");
      expect(screen.queryByText(ENDED)).toBeNull();
    },
  );

  it("also when another tab noticed it first", async () => {
    session = ANNA;
    await load("/");
    await screen.findByText("The map");
    session = null;
    await otherTab([
      ["gctp:auth:session-over", "ended"],
      ["gctp:auth:last-user", null],
    ]);
    await screen.findByText(ENDED);
  });

  it("going back doesn't show it again, also after a sign-out", async () => {
    window.history.pushState(null, "", "/welcome");
    window.history.pushState(null, "", "/tours");
    session = null;
    await load("/tours");
    await screen.findByText(ENDED);
    await signIn(ANNA);
    session = null;
    await otherTab([["gctp:auth:last-user", null]]);
    await screen.findByText("Welcome page");

    act(() => window.history.back());
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(window.location.search).toBe("");
    expect(screen.queryByText(ENDED)).toBeNull();
  });

  it("a sign-out in another tab leads to the welcome page, without the line", async () => {
    session = ANNA;
    await load("/");
    await screen.findByText("The map");
    session = null;
    await otherTab([["gctp:auth:last-user", null]]);
    await screen.findByText("Welcome page");
  });

  it("public pages stay open", async () => {
    session = null;
    await load("/welcome");
    await screen.findByText("Welcome page");
    expect(window.location.pathname).toBe("/welcome");
  });

  it("without an answer from the server the session hasn't ended", async () => {
    session = "down";
    await load("/");
    await screen.findByText("The map");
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

  it.each(["/tours", "/account"])("also at %s", async (path) => {
    await shareAs(ANNA, "a");
    session = null;
    await load(path);
    await screen.findByText(MESSAGE);
    expect(waiting()).toEqual([]);
  });

  it.each([
    ["with a file that waits", true],
    ["without one", false],
  ])("also when a call from the map is refused, %s", async (_, withFile) => {
    localStorage.setItem("gctp:auth:last-user", JSON.stringify(ANNA));
    session = ANNA;
    await load("/");
    await screen.findByText("The map");
    if (withFile) await shareAs(ANNA, "a");
    session = null;
    fireEvent.click(screen.getByRole("button", { name: "Ask the server" }));
    await screen.findByRole("heading", { name: "Sign in" });
    expect(window.location.pathname).toBe("/login");
    // One message: the share, or that the session has ended.
    expect(screen.queryByText(MESSAGE) !== null).toBe(withFile);
    expect(screen.queryByText(ENDED) !== null).toBe(!withFile);
    expect(waiting()).toEqual([]);
  });

  it("also when another tab noticed it first", async () => {
    localStorage.setItem("gctp:auth:last-user", JSON.stringify(ANNA));
    session = ANNA;
    await load("/");
    await screen.findByText("The map");
    // What the other tab leaves: no file, no last user, and its two notes.
    session = null;
    await otherTab([
      ["gctp:auth:session-over", "share"],
      ["gctp:auth:last-user", null],
    ]);
    await screen.findByText(MESSAGE);
  });

  it("asks once: later the usual pages open again", async () => {
    await shareAs(ANNA, "a");
    session = null;
    await load("/?share=a");
    await screen.findByText(MESSAGE);
    const { router } = await import("./router.js");
    await act(() => router.navigate({ to: "/privacy" }));
    await act(() => router.navigate({ to: "/" }));
    await screen.findByText("Welcome page");
  });

  it("without an answer from the server the last user is still signed in", async () => {
    await shareAs(ANNA, "a");
    session = "down";
    await load("/?share=a");
    await screen.findByText("The map");
    expect(waiting()).toEqual(["a"]);
  });
});
