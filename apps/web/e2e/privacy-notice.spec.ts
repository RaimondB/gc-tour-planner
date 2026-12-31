// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { importBeforeOpening } from "./import-files.js";
import { apiOutsidePage } from "./saved-tours.js";
import { storeBeforeOpening } from "./stored-settings.js";
import { auditScreen } from "./ux-audit.js";

/**
 * The notice that the privacy policy has changed (FR-P13): short, easy to
 * close, and not on top of a button.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const FIXTURE = fileURLToPath(
  new URL("./fixtures/smoke-pq.gpx", import.meta.url),
);
const TOUR = "E2E privacy notice";
const MIDDLE: [number, number] = [5.1214, 52.0907];

const PHONE = {
  viewport: { width: 360, height: 740 },
  hasTouch: true,
  isMobile: true,
  contextOptions: { reducedMotion: "reduce" as const },
};

const notice = (page: Page) => page.locator(".privacy-notice");

/**
 * The account saw an older policy, until it says OK. Only the page's own answer
 * changes: a new account has seen the current one.
 */
async function policyHasChanged(page: Page): Promise<void> {
  let seen = false;
  await page.route("**/api/privacy/seen", async (route) => {
    seen = true;
    await route.continue();
  });
  await page.route("**/api/privacy/status", async (route) => {
    if (seen) return route.continue();
    const response = await route.fetch();
    const status = (await response.json()) as object;
    await route.fulfill({
      response,
      json: { ...status, seenVersion: "2020-01-01" },
    });
  });
}

/** Save a tour with the account of this test. Gives its id. */
async function saveTour(page: Page): Promise<string> {
  await importBeforeOpening(page, FIXTURE);
  const { caches } = await apiOutsidePage<{ caches: { id: number }[] }>(
    page,
    `/caches?lng=${MIDDLE[0]}&lat=${MIDDLE[1]}&radiusM=2000`,
  );
  const plan = await apiOutsidePage(page, "/tours/plan", "POST", {
    cacheIds: caches.map((c) => c.id),
    timePerCacheMinutes: 3,
  });
  const { id } = await apiOutsidePage<{ id: string }>(page, "/tours", "POST", {
    name: TOUR,
    plan,
  });
  return id;
}

/** The page fits the screen: its bottom stays in reach without scrolling. */
async function expectNoScrolling(page: Page): Promise<void> {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollHeight - window.innerHeight,
    ),
  ).toBeLessThanOrEqual(0);
}

/** Whole on the screen, at most a few lines, a full-size OK, nothing under it. */
async function expectOutOfTheWay(page: Page): Promise<void> {
  await expect(notice(page)).toBeInViewport({ ratio: 1, timeout: 15_000 });
  const found = await notice(page).evaluate((el) => {
    const text = el.querySelector("span")!;
    const box = el.getBoundingClientRect();
    const ok = el.querySelector("button")!.getBoundingClientRect();
    const covered = [
      ...document.querySelectorAll("button, a[href], input, select"),
    ].filter((other) => {
      const r = other.getBoundingClientRect();
      return (
        !el.contains(other) &&
        r.width > 0 &&
        r.height > 0 &&
        r.left < box.right - 1 &&
        r.right > box.left + 1 &&
        r.top < box.bottom - 1 &&
        r.bottom > box.top + 1
      );
    });
    const words = document.createRange();
    words.selectNodeContents(text);
    const tops = [...words.getClientRects()].map((r) => Math.round(r.top / 5));
    return {
      lines: new Set(tops).size,
      ok: Math.min(ok.width, ok.height),
      covered: covered.map(
        (c) => c.getAttribute("aria-label") ?? c.textContent,
      ),
    };
  });
  expect.soft(found.covered, "controls under the notice").toEqual([]);
  expect.soft(found.lines, "lines of text").toBeLessThanOrEqual(3);
  expect.soft(found.ok, "size of OK").toBeGreaterThanOrEqual(44);
  // Nothing sticks out of the screen because the notice is there.
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect.soft(extra, "wider than the screen").toBeLessThanOrEqual(0);
}

test.describe("phone", () => {
  test.use(PHONE);

  test("covers no button on the map and at an opened tour", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await saveTour(page);
    await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
    await storeBeforeOpening(page, {
      "planner-settings": { version: 2, center: MIDDLE },
    });
    await policyHasChanged(page);

    await page.goto("/");
    await expect(page.locator(".maplibregl-canvas")).toBeVisible({
      timeout: 15_000,
    });
    await expectOutOfTheWay(page);
    await auditScreen(page, "privacy-notice-map");

    await page.goto("/tours");
    const open = page
      .locator(".tours-list__item")
      .filter({ hasText: TOUR })
      .getByRole("button", { name: "Open" });
    await expect(open).toBeVisible({ timeout: 15_000 });
    await expectOutOfTheWay(page);
    await open.tap();
    await expect(
      page.getByRole("link", { name: "Navigate to parking" }).first(),
    ).toBeVisible({ timeout: 20_000 });
    await expectOutOfTheWay(page);
    await expectNoScrolling(page);

    const ok = notice(page).getByRole("button", { name: "OK" });
    const saved = page.waitForResponse("**/api/privacy/seen");
    await ok.tap();
    expect((await saved).ok(), "the server knows about OK").toBe(true);
    await expect(notice(page)).toHaveCount(0);

    // Without the server's answer there is never a notice: wait for it first.
    const answer = page.waitForResponse("**/api/privacy/status");
    await page.reload();
    const status = (await (await answer).json()) as Record<string, string>;
    expect(status.seenVersion).toBe(status.policyVersion);
    await expect(page.locator(".maplibregl-canvas")).toBeVisible({
      timeout: 15_000,
    });
    await expect(notice(page)).toHaveCount(0);
  });

  test("covers no button at a shared tour, which still fits the screen", async ({
    page,
  }) => {
    const id = await saveTour(page);
    const { slug } = await apiOutsidePage<{ slug: string }>(
      page,
      `/tours/${id}/share`,
      "POST",
      {},
    );
    await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
    await policyHasChanged(page);
    await page.goto(`/shared/${slug}`);
    await expect(page.getByRole("heading", { name: TOUR })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator(".maplibregl-canvas")).toBeVisible({
      timeout: 15_000,
    });
    await expectOutOfTheWay(page);
    await expectNoScrolling(page);
  });

  test("covers no button on the welcome page", async ({ page }) => {
    await policyHasChanged(page);
    await page.goto("/welcome");
    await expectOutOfTheWay(page);
  });
});

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("covers no button, and OK works with the keyboard", async ({ page }) => {
    await policyHasChanged(page);
    await page.goto("/");
    await expect(page.locator(".maplibregl-canvas")).toBeVisible({
      timeout: 15_000,
    });
    await expectOutOfTheWay(page);

    await page.keyboard.press("Tab");
    await expect(notice(page).getByRole("link")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(notice(page).getByRole("button")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(notice(page)).toHaveCount(0);
    // On to the page, not back to the start of the browser window.
    await page.keyboard.press("Tab");
    await expect(page.locator(".app-header :focus")).toHaveCount(1);
  });
});
