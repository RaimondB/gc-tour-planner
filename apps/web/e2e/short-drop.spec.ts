// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { writeFileSync } from "node:fs";
import type { Locator, Page, Route, TestInfo } from "@playwright/test";
import { expect, test } from "./account.js";
import { importBeforeOpening } from "./import-files.js";
import { apiOutsidePage } from "./saved-tours.js";
import { storeBeforeOpening } from "./stored-settings.js";
import { auditScreen } from "./ux-audit.js";

/**
 * A short drop of the connection doesn't turn the app offline (FR-W4). When the
 * app checks and what counts is in `use-connectivity.test.ts`; here is what the
 * user sees with a real browser that goes offline.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const TOUR = "E2E short drop";
const MIDDLE: [number, number] = [5.342, 52.281];
const AT: [number, number][] = [
  [5.34, 52.28],
  [5.344, 52.28],
  [5.342, 52.282],
];

const gpx = () => `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP short drop</name>
  <time>${new Date().toISOString()}</time>${AT.map(
    ([lng, lat], i) => `
  <wpt lat="${lat}" lon="${lng}">
    <name>GCDROP${i + 1}</name>
    <groundspeak:cache id="${990 + i}" available="True" archived="False">
      <groundspeak:name>Short drop ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
  ).join("")}
</gpx>`;

/** My Tours with a saved tour; returns that tour in the list. */
async function openSavedTour(page: Page, info: TestInfo): Promise<Locator> {
  await importCaches(page, info);
  const { caches } = await apiOutsidePage<{ caches: { id: number }[] }>(
    page,
    `/caches?lng=${MIDDLE[0]}&lat=${MIDDLE[1]}&radiusM=1000`,
  );
  const plan = await apiOutsidePage(page, "/tours/plan", "POST", {
    cacheIds: caches.map((c) => c.id),
    timePerCacheMinutes: 3,
  });
  await apiOutsidePage(page, "/tours", "POST", { name: TOUR, plan });
  await page.goto("/tours");
  const tour = page.locator(".tours-list__item").filter({ hasText: TOUR });
  await expect(deleteButton(tour)).toBeEnabled({ timeout: 20_000 });
  return tour;
}

const deleteButton = (tour: Locator) =>
  tour.getByRole("button", { name: `Delete ${TOUR}` });

async function importCaches(page: Page, info: TestInfo): Promise<void> {
  const file = info.outputPath("short-drop.gpx");
  writeFileSync(file, gpx());
  await importBeforeOpening(page, file);
  await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
  await storeBeforeOpening(page, {
    "planner-settings": { version: 2, center: MIDDLE },
    "ui:active-step": '"caches"',
  });
}

for (const [size, use] of [
  [
    "phone",
    { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true },
  ],
  ["desktop", { viewport: { width: 1280, height: 800 } }],
] as const)
  test.describe(size, () => {
    test.use(use);

    test("no message for a short drop; offline after about 10 seconds, and back at once", async ({
      page,
    }, info) => {
      test.setTimeout(90_000);
      await importCaches(page, info);
      await page.goto("/");
      const count = page.getByText("3 caches in radius").first();
      await expect(count).toBeVisible({ timeout: 20_000 });
      const banner = page.locator(".offline-banner");

      await page.context().setOffline(true);
      await page.waitForTimeout(4_000);
      await expect(banner).toHaveCount(0);
      await page.context().setOffline(false);
      // Longer than the count would have taken.
      await page.waitForTimeout(8_000);
      await expect(banner).toHaveCount(0);
      await expect(count).toBeVisible();

      const since = Date.now();
      await page.context().setOffline(true);
      await expect(banner).toBeVisible({ timeout: 20_000 });
      expect(Date.now() - since).toBeGreaterThan(9_000);
      await page.context().setOffline(false);
      await expect(banner).toHaveCount(0, { timeout: 5_000 });
      await expect(count).toBeVisible({ timeout: 15_000 });
    });

    test("a tour deleted without a connection says so, and is still there later", async ({
      page,
    }, info) => {
      test.setTimeout(90_000);
      const tour = await openSavedTour(page, info);
      const remove = deleteButton(tour);
      let deletes = 0;
      page.on("request", (r) => {
        if (r.method() === "DELETE") deletes += 1;
      });

      await page.context().setOffline(true);
      page.once("dialog", (d) => void d.accept());
      await remove.click();
      const message = tour.getByRole("alert");
      await expect(message).toHaveText("Couldn’t delete this tour. Try again.");
      await expect(message).toBeInViewport({ ratio: 1 });
      await expect(remove).toBeEnabled();
      await auditScreen(page, "my-tours-delete-failed");

      await page.context().setOffline(false);
      await page.waitForTimeout(3_000);
      expect(deletes).toBeLessThanOrEqual(1);
      await page.reload();
      await expect(tour).toBeVisible({ timeout: 20_000 });
      expect(deletes).toBeLessThanOrEqual(1);
    });
  });

test("a delete without an answer is given up with a message, and doesn't go out later", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const tour = await openSavedTour(page, info);
  // The signal dies unnoticed: the request stays open.
  let held: Route | undefined;
  await page.route("**/api/tours/*", (r) =>
    r.request().method() === "DELETE" ? void (held = r) : r.fallback(),
  );
  page.once("dialog", (d) => void d.accept());
  await deleteButton(tour).press("Enter");
  await expect(tour.getByRole("alert")).toHaveText(
    "Couldn’t delete this tour. Try again.",
    { timeout: 20_000 },
  );
  await expect(deleteButton(tour)).toBeFocused();
  await held!.continue().catch(() => {});
  await page.reload();
  await expect(tour).toBeVisible({ timeout: 20_000 });
});

test("a deleted tour leaves the list, also when the answer is lost", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const tour = await openSavedTour(page, info);
  await page.route("**/api/tours/*", async (r) => {
    if (r.request().method() !== "DELETE") return r.fallback();
    await r.fetch();
    await r.abort();
  });
  page.once("dialog", (d) => void d.accept());
  await deleteButton(tour).click();
  await expect(tour).toHaveCount(0, { timeout: 15_000 });
});

test("caches that couldn't be loaded in a short drop appear by themselves", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  await importCaches(page, info);
  await page.route("**/api/**", (r) =>
    /\/api\/(health|caches)/.test(r.request().url()) ? r.abort() : r.fallback(),
  );
  await page.goto("/");
  const panel = page.locator(".command-panel");
  await expect(panel.getByText("No caches here yet").first()).toBeVisible({
    timeout: 20_000,
  });
  await page.unroute("**/api/**");
  await expect(page.getByText("3 caches in radius").first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator(".offline-banner")).toHaveCount(0);
});
