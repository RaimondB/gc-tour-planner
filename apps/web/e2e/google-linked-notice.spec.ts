// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import {
  test as testAsDevUser,
  type Locator,
  type Page,
} from "@playwright/test";
import { expect, test } from "./account.js";
import { importBeforeOpening } from "./import-files.js";

const FIXTURE = fileURLToPath(
  new URL("./fixtures/smoke-pq.gpx", import.meta.url),
);

/**
 * The message after the first Google sign-in to an existing account (FR-P5b).
 * The API's side, up to the address with the marker, is covered by
 * google-sign-in.integration.spec; here the app opens at that address.
 */
for (const device of [
  { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
  {
    name: "phone",
    use: {
      viewport: { width: 412, height: 915 },
      hasTouch: true,
      isMobile: true,
    },
  },
  {
    // Here the page is wider than the screen.
    name: "very small phone",
    use: {
      viewport: { width: 320, height: 568 },
      hasTouch: true,
      isMobile: true,
    },
  },
])
  test.describe(device.name, () => {
    test.use(device.use);

    test("says what happened, closes, and stays away after a reload", async ({
      page,
    }) => {
      const notice = page.getByRole("status").locator(".google-linked-notice", {
        hasText: "Your account is now linked to Google.",
      });

      await page.goto("/?from=google&google_linked=1");
      await expect(notice).toBeInViewport({ ratio: 1, timeout: 15_000 });
      const { width, height } = device.use.viewport;
      const box = (await notice.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      await expect(notice).toContainText("disconnected paired devices");
      await expect(page).toHaveURL(/\/\?from=google$/);

      await notice.getByRole("button", { name: "Close" }).click();
      await expect(notice).toHaveCount(0);
      await expect(page.getByRole("main")).toBeFocused();

      await page.reload();
      await expect(page.locator(".maplibregl-canvas")).toBeVisible({
        timeout: 15_000,
      });
      await expect(notice).toHaveCount(0);
      await expect(page).toHaveURL(/\/\?from=google$/);
    });

    test("closes on Escape and continues at the page", async ({ page }) => {
      await page.goto("/?google_linked=1");
      const notice = page.locator(".google-linked-notice");
      await expect(notice).toBeVisible({ timeout: 15_000 });
      await page.keyboard.press("Escape");
      await expect(notice).toHaveCount(0);
      await expect(page.getByRole("main")).toBeFocused();
    });

    test("leads to Account, where a new password can be set", async ({
      page,
    }) => {
      await page.goto("/?google_linked=1");
      await page
        .getByRole("status")
        .filter({ hasText: "Your account is now linked to Google." })
        .getByRole("link", { name: "Account" })
        .click();
      await expect(
        page.getByRole("heading", { name: "Set a password" }),
      ).toBeVisible();
      await expect(page).toHaveURL(/\/account$/);
    });
  });

/** Everything else in the app that closes on Escape. */
const OPENERS: {
  name: string;
  open: (page: Page) => Promise<void>;
  thing: (page: Page) => Locator;
  /** Only an admin sees it, and the dev user is one. */
  admin?: true;
  /** Only there once the account has caches. */
  caches?: true;
}[] = [
  {
    name: "the profile panel",
    open: (page) => page.getByRole("button", { name: "Edit profile" }).click(),
    thing: (page) => page.locator(".slide-in__panel"),
  },
  {
    name: "the map overlay menu",
    open: (page) => page.getByRole("button", { name: "Map overlay" }).click(),
    thing: (page) => page.getByRole("menu", { name: "Map overlay" }),
  },
  {
    name: "the saved tours menu",
    open: (page) => page.getByRole("button", { name: "Saved tours" }).click(),
    thing: (page) => page.getByRole("menu", { name: "Saved tours" }),
  },
  {
    name: "the admin tools",
    open: (page) => page.getByRole("button", { name: "Admin" }).click(),
    thing: (page) => page.getByRole("dialog", { name: "Admin tools" }),
    admin: true,
  },
  {
    name: "drawing an area",
    open: async (page) => {
      await page.getByRole("button", { name: "Pick a cluster" }).click();
      await page.locator(".map-draw-area-btn").click();
    },
    thing: (page) => page.locator('.map-draw-area-btn[aria-pressed="true"]'),
    caches: true,
  },
];

test.describe("one Escape closes one thing", () => {
  // High enough for the message not to cover the map's buttons.
  test.use({ viewport: { width: 1280, height: 1100 } });

  for (const { name, open, thing, admin, caches } of OPENERS)
    (admin ? testAsDevUser : test)(
      `first ${name}, then the message`,
      async ({ page }) => {
        if (caches) await importBeforeOpening(page, FIXTURE);
        await page.goto("/?google_linked=1");
        const notice = page.locator(".google-linked-notice");
        await expect(notice).toBeVisible({ timeout: 15_000 });
        await open(page);
        await expect(thing(page)).toBeVisible();

        await page.keyboard.press("Escape");
        await expect(thing(page)).toHaveCount(0);
        await expect(notice).toBeVisible();

        await page.keyboard.press("Escape");
        await expect(notice).toHaveCount(0);
      },
    );
});
