// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";

const scrolled = (page: Page) => page.evaluate(() => Math.round(scrollY));

/** The welcome page as a visitor sees it, after its first pictures. */
async function openWelcome(page: Page): Promise<void> {
  await page.route("**/api/auth/me", (r) =>
    r.fulfill({ status: 401, json: { message: "Unauthorized" } }),
  );
  await page.goto("/welcome");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

for (const [device, use] of [
  ["desktop", { viewport: { width: 1280, height: 800 } }],
  [
    "phone",
    {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    },
  ],
] as const)
  test.describe(device, () => {
    test.use(use);

    test("going back returns to the same place on the page", async ({
      page,
    }) => {
      await openWelcome(page);
      for (const [link, there] of [
        [page.locator("main").getByText("Create account").last(), "/register"],
        [page.getByRole("link", { name: "Privacy policy" }), "/privacy"],
      ] as const) {
        await link.scrollIntoViewIfNeeded();
        const before = await scrolled(page);
        expect(before).toBeGreaterThan(1000);

        await link.click();
        await expect(page).toHaveURL(new RegExp(`${there}$`));
        await expect(link).toBeHidden();

        await page.goBack();
        await expect(link).toBeInViewport();
        expect(Math.abs((await scrolled(page)) - before)).toBeLessThan(100);
      }
    });

    test("the coverage map doesn't move what is below it", async ({ page }) => {
      await openWelcome(page);
      const height = () =>
        page.evaluate(() => document.documentElement.scrollHeight);
      const before = await height();
      await page.locator("#coverage").scrollIntoViewIfNeeded();
      await expect(page.locator(".region-request")).toBeVisible();
      await expect(page.locator(".coverage-map__legend")).toBeVisible();
      // The legend is longer or shorter with the regions of the deployment.
      expect(Math.abs((await height()) - before)).toBeLessThan(100);
    });
  });

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true });

  test("a phone doesn't load the pictures of the computer", async ({
    page,
  }) => {
    const loaded: string[] = [];
    page.on("response", (res) => {
      if (res.request().resourceType() === "image") loaded.push(res.url());
    });
    await openWelcome(page);
    await page.locator("footer").scrollIntoViewIfNeeded();
    await expect.poll(() => loaded.join()).toContain("step-3");
    expect(loaded.join()).not.toMatch(/hero-(desktop|phone)/);
  });
});
