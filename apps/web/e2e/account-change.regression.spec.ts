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

/**
 * Client state belongs to the signed-in account and is reset when the account
 * changes (FR-P6): queries, the opened tour, the offline copies and, for a
 * different account, the planner's stored settings.
 *
 * The account's own answers are faked per session (`fake-accounts.ts`). The
 * service worker is off in a dev build (ADR-0029); its part is covered by
 * `account-epoch.test.ts` and `check:pwa-account`.
 */

const SLOW_MS = 2500;
const NEAR = CENTER.map((v) => v + 0.01);
/** What a planner leaves in this browser that says where someone was. */
const PLACE_STATE: Record<string, unknown> = {
  "gctp:drawn-area": [CENTER, NEAR, [CENTER[0], NEAR[1]], CENTER],
  "gctp:viewport": { center: CENTER, zoom: 13 },
  "gctp:search": { center: CENTER },
  "gctp:plan-edits:0badcafe": { 0: { kind: "alt", altIndex: 1 } },
};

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

/** Open the planner as `a`, over its cache, with its tour opened. */
async function useAs(page: Page, a: FakeAccount): Promise<void> {
  server.session = a;
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await page.evaluate((center) => {
    localStorage.setItem(
      "gctp:planner-settings",
      JSON.stringify({ version: 2, center }),
    );
  }, CENTER);
  await page.reload();
  await expect
    .poll(() => cachesOnMap(page), { timeout: 15_000 })
    .toContain(a.mark);
  await page.getByRole("link", { name: "My tours" }).first().click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Planned loop" })).toBeVisible(
    { timeout: 15_000 },
  );
  await expect.poll(() => offlineTours(page)).toEqual([a.tourId]);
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

test("an expired session stays on the sign-in page, and the next account starts empty", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  const paths = await watchPaths(page);
  server.session = null;
  await page.getByRole("link", { name: "My tours" }).first().click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });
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
  await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });
  await page.waitForTimeout(3000);
  expect(await paths()).toEqual(["/", "/login"]);
  await expect(page.locator(".maplibregl-canvas")).toHaveCount(0);
});

test("another account that arrives with a page load starts empty", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  await page.evaluate((state) => {
    for (const [k, v] of Object.entries(state))
      localStorage.setItem(k, JSON.stringify(v));
    localStorage.setItem("gctp:reticle-hint-seen", "true");
  }, PLACE_STATE);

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
  const stored = await page.evaluate(() => ({ ...localStorage }));
  expect(JSON.stringify(stored)).not.toContain(String(CENTER[1]));
  expect(Object.keys(stored)).not.toContain("gctp:plan-edits:0badcafe");
  expect(stored["gctp:opened-tour-id"] ?? "null").toBe("null");
  // A hint seen on this device stays seen.
  expect(stored["gctp:reticle-hint-seen"]).toBe("true");
  await expect.poll(() => offlineTours(page)).toEqual([]);

  await expectOwnData(page, BEN);
  await expectNeverSeen(page);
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
  expect(await offlineTours(page)).not.toContain(ANNA.tourId);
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
  expect(await offlineTours(page)).toEqual([ANNA.tourId]);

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
  expect(
    await page.evaluate(() => localStorage.getItem("gctp:planner-settings")),
  ).toContain(String(CENTER[0]));
});

test("a find that still has to be sent waits for its own account", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await useAs(page, ANNA);
  await signOut(page);
  await expect(page).toHaveURL(/\/welcome$/);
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
    [ANNA.id, ANNA.cacheId] as const,
  );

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
