// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test, type Page } from "@playwright/test";
import { ANNA, BEN, FakeServer, type FakeAccount } from "./fake-accounts.js";

/**
 * Sharing a file needs sign-in (FR-I21). The service worker is off in a dev
 * build, so this opens the address it redirects to after a share, with the file
 * where it leaves it. `check:pwa-account` shares with the real worker.
 */

const MESSAGE = "Sign in, then share the file again.";

/** What the service worker leaves after a share while `a` is signed in. */
const leaveSharedFile = (page: Page, a: FakeAccount) =>
  page.evaluate(async (account) => {
    const cache = await caches.open("shared-files");
    await cache.put(
      "/_shared/batch/0/a.gpx",
      new Response("<gpx/>", {
        headers: {
          "X-Gctp-Account": account,
          "X-Gctp-Shared-At": String(Date.now()),
        },
      }),
    );
  }, a.id);

const sharedFiles = (page: Page) =>
  page.evaluate(
    async () => (await (await caches.open("shared-files")).keys()).length,
  );

async function signIn(page: Page, a: FakeAccount): Promise<void> {
  await page.getByLabel("Email").fill(a.email);
  await page.getByLabel("Password").fill("a long passphrase 42");
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** The planner, with nothing about the share. */
async function expectPlainPlanner(page: Page): Promise<void> {
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await page.waitForTimeout(1000);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText(MESSAGE)).toHaveCount(0);
  await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
}

for (const [size, viewport] of [
  ["desktop", { width: 1280, height: 800 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test(`on a ${size}, a file shared while signed out or after the session expired is shared again after signing in`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    test.setTimeout(90_000);
    const server = new FakeServer();
    await server.install(page);

    // Signed out, and sharing twice.
    for (let i = 0; i < 2; i++) {
      await page.goto("/?share=failed");
      await expect(page.getByText(MESSAGE)).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Sign in" }),
      ).toBeVisible();
    }
    await page.reload();
    await expect(page.getByText(MESSAGE)).toBeVisible();
    await signIn(page, ANNA);
    await expectPlainPlanner(page);
    await page.reload();
    await expectPlainPlanner(page);

    // Signed in: the review, as always.
    await leaveSharedFile(page, ANNA);
    await page.goto("/?share=batch");
    const review = page.getByRole("dialog", { name: "Import shared files" });
    await expect(review).toBeVisible({ timeout: 15_000 });

    // The session is over, and the next account gets nothing of it.
    server.session = null;
    await page.goto("/?share=batch");
    await expect(page.getByText(MESSAGE)).toBeVisible();
    expect(await sharedFiles(page)).toBe(0);
    await signIn(page, BEN);
    await expectPlainPlanner(page);
  });
}
