// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test, type Page } from "@playwright/test";
import {
  ANNA,
  BEN,
  CENTER,
  FakeServer,
  type FakeAccount,
} from "./fake-accounts.js";
import { openYourCaches } from "./import-files.js";

/**
 * Client state belongs to the signed-in account and is reset when the account
 * changes (FR-P6): queries, the opened tour and the offline copies. The
 * planner's stored settings stay, each account with its own.
 *
 * The account's own answers are faked per session (`fake-accounts.ts`). The
 * service worker is off in a dev build (ADR-0029); its part is covered by
 * `account-epoch.test.ts` and `check:pwa-account`.
 */

const SLOW_MS = 2500;
const NEAR = CENTER.map((v) => v + 0.01);
/** What a planner leaves in this browser that says where someone was. */
const PLACE_STATE: Record<string, unknown> = {
  "drawn-area": [CENTER, NEAR, [CENTER[0], NEAR[1]], CENTER],
  viewport: { center: CENTER, zoom: 13 },
  "ui:active-step": "clusters",
  "plan-edits:0badcafe": { 0: { kind: "alt", altIndex: 1 } },
};
const keyOf = (a: FakeAccount, name: string) => `gctp:account:${a.id}:${name}`;
const offlineId = (a: FakeAccount) => `${a.id}/${a.tourId}`;

let server: FakeServer;

test.beforeEach(async ({ page }) => {
  server = new FakeServer();
  await server.install(page);
});

/** Note every moment this page shows something of `a`, from now on. */
async function watchFor(page: Page, a: FakeAccount): Promise<void> {
  await page.evaluate((mark) => {
    const w = window as any;
    w.__seen = [];
    clearInterval(w.__watch);
    w.__watch = setInterval(async () => {
      if (document.body.innerText.includes(mark)) w.__seen.push("text");
      const map = w.__gctp?.map;
      if (!map?.style) return;
      for (const id of ["gctp-caches", "gctp-saved-tours", "gctp-tour-stops"]) {
        const data = await map
          .getSource(id)
          ?.getData()
          .catch(() => null);
        if (JSON.stringify(data ?? "").includes(mark)) w.__seen.push(id);
      }
    }, 40);
  }, a.mark);
}

async function expectNeverSeen(page: Page): Promise<void> {
  const seen = await page.evaluate(() => (window as any).__seen as string[]);
  expect([...new Set(seen)]).toEqual([]);
}

/** Every page this tab shows from now on, in order. */
async function watchPaths(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen = ((window as any).__paths = [location.pathname]);
    setInterval(() => {
      if (seen.at(-1) !== location.pathname) seen.push(location.pathname);
    }, 5);
  });
  return () => page.evaluate(() => (window as any).__paths as string[]);
}

/** What the map draws as caches, as text. */
async function cachesOnMap(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const src = (window as any).__gctp?.map?.getSource("gctp-caches");
    return JSON.stringify((await src?.getData()) ?? "");
  });
}

/** Ids of the tours kept for offline use. */
async function offlineTours(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open("gctp-tours", 1);
        open.onupgradeneeded = () =>
          open.result.createObjectStore("tours", { keyPath: "id" });
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const keys = open.result
            .transaction("tours")
            .objectStore("tours")
            .getAllKeys();
          keys.onsuccess = () => {
            open.result.close();
            resolve(keys.result.map(String));
          };
        };
      }),
  );
}

async function storeAll(page: Page, items: Record<string, unknown>) {
  await page.evaluate((all) => {
    for (const [k, v] of Object.entries(all))
      localStorage.setItem(k, JSON.stringify(v));
  }, items);
}

const allStored = (page: Page) =>
  page.evaluate(() => ({ ...localStorage }) as Record<string, string>);

/** Open the planner as `a`, over its cache, with its tour opened. */
async function useAs(page: Page, a: FakeAccount): Promise<void> {
  server.session = a;
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await storeAll(page, {
    [keyOf(a, "planner-settings")]: { version: 2, center: CENTER },
  });
  await page.reload();
  await expect
    .poll(() => cachesOnMap(page), { timeout: 15_000 })
    .toContain(a.mark);
  await page.getByRole("link", { name: "My tours" }).first().click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Planned loop" })).toBeVisible(
    { timeout: 15_000 },
  );
  await expect.poll(() => offlineTours(page)).toEqual([offlineId(a)]);
}

async function signUp(page: Page, a: FakeAccount): Promise<void> {
  await page.getByLabel("Display name").fill(a.displayName);
  await page.getByLabel("Email").fill(a.email);
  await page.getByLabel("Password").fill("a long passphrase 42");
  await page.getByRole("button", { name: "Create account" }).click();
}

async function signIn(page: Page, a: FakeAccount): Promise<void> {
  await page.getByLabel("Email").fill(a.email);
  await page.getByLabel("Password").fill("a long passphrase 42");
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** The planner and My Tours of `a`, once its answers are there. */
async function expectOwnData(page: Page, a: FakeAccount): Promise<void> {
  await page.getByRole("link", { name: "My tours" }).first().click();
  await expect(page.getByText(`${a.mark} tour`)).toBeVisible({
    timeout: 15_000,
  });
}

const signOut = (page: Page) =>
  page.getByRole("button", { name: "Sign out" }).click();

test("signing up after a sign-out in the same tab starts empty", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  await signOut(page);
  await expect(page).toHaveURL(/\/welcome$/);
  await page.getByRole("link", { name: "Create account" }).first().click();

  server.delayMs = SLOW_MS;
  await watchFor(page, ANNA);
  await signUp(page, BEN);
  await expect(page).toHaveURL(/\/$/);
  await page.waitForTimeout(SLOW_MS);
  await expectOwnData(page, BEN);
  await expectNeverSeen(page);
});

test("the next account sees no files or message of the import before it (FR-I25)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  await page.route("**/api/gpx/upload", (route) =>
    route.fulfill({
      status: 429,
      headers: { "Retry-After": "600" },
      json: {
        statusCode: 429,
        code: "import_hour_full",
        message: "You can import 100 files an hour.",
      },
    }),
  );
  const annas = await openYourCaches(page);
  await annas.locator('input[type="file"]').setInputFiles({
    name: `${ANNA.mark}.gpx`,
    mimeType: "application/gpx+xml",
    buffer: Buffer.from('<gpx><wpt lat="52" lon="5"/></gpx>'),
  });
  await expect(annas).toContainText("You can import 100 files an hour.");
  await expect(annas).toContainText(`${ANNA.mark}.gpx`);
  await annas.getByRole("button", { name: "Close" }).click();

  await signOut(page);
  await expect(page).toHaveURL(/\/welcome$/);
  await page.getByRole("link", { name: "Sign in" }).first().click();
  await signIn(page, BEN);
  await expect(page).toHaveURL(/\/$/);
  const bens = await openYourCaches(page);
  await expect(bens).toContainText("Choose GPX or Pocket Query zip files");
  await expect(bens.locator(".import-results")).toHaveCount(0);
  await expect(bens).not.toContainText("You can import 100 files an hour.");
});

/** The sign-in page after a session has ended. */
const ENDED = /\/login\?session=ended$/;

test("an expired session stays on the sign-in page, and the next account starts empty", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  const paths = await watchPaths(page);
  // My Tours reads every tour; nothing asks for it before the click.
  server.endsAt = `/tours/${ANNA.tourId}`;
  await page.getByRole("link", { name: "My tours" }).first().click();
  await expect(page).toHaveURL(ENDED, { timeout: 15_000 });
  await page.waitForTimeout(3000);
  expect(await paths()).toEqual(["/", "/tours", "/login"]);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.locator(".maplibregl-canvas")).toHaveCount(0);

  await page.getByRole("link", { name: "Create one" }).click();
  server.delayMs = SLOW_MS;
  await watchFor(page, ANNA);
  await signUp(page, BEN);
  await expect(page).toHaveURL(/\/$/);
  await page.waitForTimeout(SLOW_MS);
  await expectOwnData(page, BEN);
  await expectNeverSeen(page);
});

test("a session that expires on the map stays on the sign-in page", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await useAs(page, ANNA);
  await page.getByRole("button", { name: /Find caches/ }).click();
  const radius = page.getByRole("button", { name: "2 km", exact: true });
  await expect(radius).toBeVisible();
  await page.waitForTimeout(1000);
  const paths = await watchPaths(page);
  server.session = null;
  await radius.click();
  await expect(page).toHaveURL(ENDED, { timeout: 15_000 });
  await page.waitForTimeout(3000);
  expect(await paths()).toEqual(["/", "/login"]);
  await expect(page.locator(".maplibregl-canvas")).toHaveCount(0);
});

for (const [device, use] of [
  ["desktop", { viewport: { width: 1280, height: 800 } }],
  [
    "phone",
    { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true },
  ],
] as const)
  test.describe(device, () => {
    test.use(use);

    test("after a session has ended, the sign-in page says so, and signing in opens the map (FR-P7)", async ({
      page,
    }) => {
      test.setTimeout(90_000);
      await useAs(page, ANNA);
      server.endsAt = `/tours/${ANNA.tourId}`;
      await page.getByRole("link", { name: "My tours" }).first().click();
      const line = page.getByText(
        "You've been signed out. Sign in to continue.",
        { exact: true },
      );
      await expect(line).toBeVisible({ timeout: 15_000 });
      await expect(page).toHaveURL(ENDED);
      await page.reload();
      await expect(line).toBeVisible();

      await signIn(page, ANNA);
      await expect(page).toHaveURL(/\/$/);
      await expect(page.locator(".maplibregl-canvas")).toBeVisible({
        timeout: 15_000,
      });
      await expect(line).toBeHidden();
    });
  });

test("another account that arrives with a page load starts empty, and the first finds its own settings again", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await useAs(page, ANNA);
  await storeAll(page, {
    ...Object.fromEntries(
      Object.entries(PLACE_STATE).map(([k, v]) => [keyOf(ANNA, k), v]),
    ),
    "gctp:reticle-hint-seen": true,
  });

  server.session = BEN;
  await page.goto("/?keep=this");
  await watchFor(page, ANNA);
  // Ben's planner opens at the default place, so not over the test caches.
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  expect(new URL(page.url()).search).toBe("?keep=this");
  await expect(
    page.getByRole("heading", { name: "Planned loop" }),
  ).toBeHidden();
  await expect(page.getByRole("region", { name: "Your area" })).toBeHidden();
  const stored = await allStored(page);
  const bens = Object.entries(stored).filter(([k]) => k.includes(BEN.id));
  expect(bens.length).toBeGreaterThan(3);
  expect(JSON.stringify(bens)).not.toContain(String(CENTER[1]));
  expect(bens.map(([k]) => k)).not.toContain(keyOf(BEN, "plan-edits:0badcafe"));
  // A hint seen on this device stays seen.
  expect(stored["gctp:reticle-hint-seen"]).toBe("true");
  // Offline copies don't outlive the account's session.
  expect(stored[keyOf(ANNA, "opened-tour-id")]).toBeUndefined();
  await expect.poll(() => offlineTours(page)).toEqual([]);
  await expectOwnData(page, BEN);
  await expectNeverSeen(page);

  server.session = ANNA;
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Your area" })).toBeVisible({
    timeout: 15_000,
  });
  await expect
    .poll(() => cachesOnMap(page), { timeout: 15_000 })
    .toContain(ANNA.mark);
  const again = await allStored(page);
  for (const name of ["drawn-area", "viewport", "plan-edits:0badcafe"])
    expect(again[keyOf(ANNA, name)], name).toBeTruthy();
});

test("settings stored without an account go to the last signed-in user", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const lastUser = {
    id: ANNA.id,
    email: ANNA.email,
    displayName: ANNA.displayName,
    isAdmin: false,
  };
  // A file of the site, so that the app isn't running yet.
  await page.goto("/icons/icon-source.svg");
  await storeAll(page, {
    "gctp:auth:last-user": lastUser,
    "gctp:planner-settings": { version: 2, center: CENTER },
    "gctp:drawn-area": PLACE_STATE["drawn-area"],
    "gctp:ui:active-step": "clusters",
  });

  server.session = BEN;
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("region", { name: "Your area" })).toBeHidden();

  server.session = ANNA;
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Your area" })).toBeVisible({
    timeout: 15_000,
  });
  // Everything stored has an account now, or is known to be the device's.
  expect(
    Object.keys(await allStored(page)).filter(
      (k) =>
        !k.startsWith("gctp:account:") &&
        ![
          "gctp:auth:last-user",
          "gctp:reticle-hint-seen",
          "gctp:ui:sheet-snap",
        ].includes(k),
    ),
  ).toEqual([]);
});

test("an answer for the previous account that arrives late is dropped", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  // My Tours fetches every tour for offline use; those answers are on their way.
  server.delayMs = SLOW_MS;
  await page.getByRole("link", { name: "My tours" }).first().click();
  await expect(page.getByText(`${ANNA.mark} tour`)).toBeVisible();
  const asked = page.waitForRequest(`**/api/tours/${ANNA.tourId}`);
  await page.reload();
  await asked;
  await page.getByRole("link", { name: /Back to planner/ }).click();
  await signOut(page);
  await expect(page).toHaveURL(/\/welcome$/);
  await page.getByRole("link", { name: "Create account" }).first().click();
  await watchFor(page, ANNA);
  server.delayMs = 0;
  await signUp(page, BEN);
  await expect(page).toHaveURL(/\/$/);
  await page.waitForTimeout(SLOW_MS + 500);
  expect(await offlineTours(page)).not.toContain(offlineId(ANNA));
  await expectOwnData(page, BEN);
  await expectNeverSeen(page);
});

test("another tab follows when the account changes", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  const other = await context.newPage();
  await server.install(other);
  await other.goto("/tours");
  await expect(other.getByText(`${ANNA.mark} tour`)).toBeVisible();

  await signOut(page);
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(other).toHaveURL(/\/(login|welcome)$/, { timeout: 5_000 });
  await expect(other.getByText(`${ANNA.mark} tour`)).toBeHidden();

  await page.getByRole("link", { name: "Sign in" }).first().click();
  await signIn(page, BEN);
  await expect(page).toHaveURL(/\/$/);
  await expect(other).toHaveURL(/\/$/, { timeout: 5_000 });
  await expectOwnData(other, BEN);
});

test("the same person keeps the settings, and offline the session and tours", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);

  // No connection: the session check fails, which is not a sign-out.
  server.offline = true;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Planned loop" })).toBeVisible(
    { timeout: 15_000 },
  );
  await expect(page.locator(".app-header__user-name")).toHaveText(
    ANNA.displayName,
  );
  expect(await offlineTours(page)).toEqual([offlineId(ANNA)]);

  server.offline = false;
  await page.reload();
  await signOut(page);
  await expect(page).toHaveURL(/\/welcome$/);
  await page.getByRole("link", { name: "Sign in" }).first().click();
  await signIn(page, ANNA);
  await expect(page).toHaveURL(/\/$/);
  await expect
    .poll(() => cachesOnMap(page), { timeout: 15_000 })
    .toContain(ANNA.mark);
  // The opened tour was closed with the session, and so was its step.
  await expect(page.getByText("Pick a cluster first.")).toBeHidden();
  await expect(
    page.getByRole("button", { name: /Find clusters/ }),
  ).toBeVisible();
  expect((await allStored(page))[keyOf(ANNA, "planner-settings")]).toContain(
    String(CENTER[0]),
  );
});

const NO_CONNECTION = "Sign-out failed. It needs a connection.";

test("signing out without a connection says so and changes nothing (FR-P6)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  const message = page.getByRole("alert").filter({ hasText: NO_CONNECTION });
  const tour = page.getByRole("heading", { name: "Planned loop" });

  server.offline = true;
  await signOut(page);
  await expect(message).toBeVisible();
  await expect(tour).toBeVisible();
  await signOut(page);
  await expect(message).toHaveCount(1);
  expect(await offlineTours(page)).toEqual([offlineId(ANNA)]);

  // Back so soon that the app may not have noticed the drop itself.
  server.offline = false;
  await expect(message).toBeHidden({ timeout: 15_000 });

  server.offline = true;
  await signOut(page);
  await expect(message).toBeVisible();
  await page.reload();
  await expect(tour).toBeVisible({ timeout: 15_000 });
  await expect(message).toBeHidden();

  server.offline = false;
  await signOut(page);
  await expect(page).toHaveURL(/\/welcome$/);
  expect(await offlineTours(page)).toEqual([]);
});

test("on a phone, a sign-out without an answer shows that it is busy, then gives up (FR-P6)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  await page.setViewportSize({ width: 360, height: 740 });
  const tapSignOut = async () => {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
  };

  server.signOutHangs = true;
  await tapSignOut();
  await expect(page.getByText("Signing out…")).toBeVisible();
  const message = page.getByRole("alert").filter({ hasText: NO_CONNECTION });
  await expect(message).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Signing out…")).toBeHidden();
  await message.getByRole("button", { name: "Dismiss" }).click();
  await expect(message).toBeHidden();

  server.signOutHangs = false;
  await tapSignOut();
  await expect(page).toHaveURL(/\/welcome$/);
});

/** A find of an ended walk that the server doesn't have yet. */
async function storeUnsentFind(page: Page, a: FakeAccount): Promise<void> {
  await page.evaluate(
    ([user, cacheId]) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("gctp-walk", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("session");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("session", "readwrite");
          tx.objectStore("session").put(true, ["find", user!, cacheId!]);
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    [a.id, a.cacheId] as const,
  );
}

test("a find that still has to be sent waits for its own account", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  await signOut(page);
  await expect(page).toHaveURL(/\/welcome$/);
  await storeUnsentFind(page, ANNA);

  await page.getByRole("link", { name: "Sign in" }).first().click();
  await signIn(page, BEN);
  await expectOwnData(page, BEN);
  expect(server.finds).toEqual([]);

  await page.getByRole("link", { name: /Back to planner/ }).click();
  await signOut(page);
  await expect(page).toHaveURL(/\/welcome$/);
  await page.getByRole("link", { name: "Sign in" }).first().click();
  await signIn(page, ANNA);
  await expect
    .poll(() => server.finds, { timeout: 15_000 })
    .toEqual([{ account: ANNA.id, cacheId: ANNA.cacheId }]);
});

test("deleting an account removes only its own data, also with a second tab open", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  await signOut(page);
  await expect(page).toHaveURL(/\/welcome$/);
  await storeUnsentFind(page, ANNA);

  await page.getByRole("link", { name: "Sign in" }).first().click();
  await signIn(page, BEN);
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  const other = await context.newPage();
  await server.install(other);
  await other.goto("/");
  await expect(other.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  const bens = async () =>
    Object.keys(await allStored(page)).filter((k) => k.includes(BEN.id));
  await expect.poll(async () => (await bens()).length).toBeGreaterThan(3);

  await page.getByRole("link", { name: "Account" }).first().click();
  await page.getByRole("button", { name: /Delete my account/ }).click();
  await page.getByLabel(/Type your account email/).fill(BEN.email);
  await page.locator(".privacy-section__delete button[type='submit']").click();
  await expect(page).toHaveURL(/\/welcome$/, { timeout: 15_000 });
  await expect(other).toHaveURL(/\/(login|welcome)$/, { timeout: 5_000 });
  await other.waitForTimeout(1500);
  expect(await bens()).toEqual([]);
  expect(await allStored(page)).toHaveProperty([
    keyOf(ANNA, "planner-settings"),
  ]);

  await page.getByRole("link", { name: "Sign in" }).first().click();
  await signIn(page, ANNA);
  await expect
    .poll(() => server.finds, { timeout: 15_000 })
    .toEqual([{ account: ANNA.id, cacheId: ANNA.cacheId }]);
});

/** The API returns here with a marker after some Google sign-ins (FR-P5b). */
test.describe("the message after a Google sign-in", () => {
  const notice = (page: Page) => page.locator(".google-linked-notice");
  async function expectBensMessage(page: Page): Promise<void> {
    await expect(page.getByText(BEN.displayName)).toBeVisible({
      timeout: 15_000,
    });
    await expect(notice(page)).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    // It stays.
    await page.waitForTimeout(1000);
    await expect(notice(page)).toBeVisible();
    await expect(page.getByText(ANNA.displayName)).toHaveCount(0);
  }

  test("shows when the browser remembers nobody", async ({ page }) => {
    server.session = BEN;
    await page.goto("/?google_linked=1");
    await expectBensMessage(page);
  });

  test("shows when the browser remembers another account", async ({ page }) => {
    await useAs(page, ANNA);
    server.session = BEN;
    await page.goto("/?google_linked=1");
    await expectBensMessage(page);
  });

  test("shows when the page first opens as another account", async ({
    page,
  }) => {
    await useAs(page, ANNA);
    server.session = BEN;
    // A slow server: the service worker's stored answer opens the page.
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        headers: { "X-Gctp-Stored": "1" },
        json: {
          id: ANNA.id,
          email: ANNA.email,
          displayName: ANNA.displayName,
          isAdmin: false,
        },
      }),
    );
    await page.route("**/api/auth/me/", async (route) => {
      await answered;
      await route.fallback();
    });
    await page.goto("/?google_linked=1");
    await expect(page.getByText(ANNA.displayName)).toBeVisible({
      timeout: 15_000,
    });
    answer();
    await expectBensMessage(page);
  });
});
