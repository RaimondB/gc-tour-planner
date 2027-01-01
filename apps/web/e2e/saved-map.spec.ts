// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./account.js";
import { goOffline, goOnline, knowsConnection } from "./connection.js";
import { importBeforeOpening } from "./import-files.js";
import { expectMapCredit, expectTourDrawn } from "./map-markers.js";
import { partWater, sendTile, serveMap } from "./map-server.mjs";
import { apiOutsidePage } from "./saved-tours.js";
import { storeBeforeOpening } from "./stored-settings.js";
import {
  auditScreen,
  axeFindings,
  knownIssue,
  touchFindings,
} from "./ux-audit.js";

/**
 * Saving a tour's map for offline use (FR-W9). The limits, the failures one by
 * one and other accounts are in the unit tests; the restart of the installed
 * app without a connection is in `check:pwa-account`.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const FIXTURE = fileURLToPath(
  new URL("./fixtures/smoke-pq.gpx", import.meta.url),
);
const TOUR = "E2E saved map";
const MIDDLE: [number, number] = [5.1214, 52.0907];

/**
 * A saved tour, opened. Gives its number of stops: the planner may leave a cache
 * out, and does so with the straight routes on GitHub.
 */
async function openTour(page: Page): Promise<number> {
  await importBeforeOpening(page, FIXTURE);
  const { caches } = await apiOutsidePage<{ caches: { id: number }[] }>(
    page,
    `/caches?lng=${MIDDLE[0]}&lat=${MIDDLE[1]}&radiusM=2000`,
  );
  expect(caches).toHaveLength(3);
  const plan = await apiOutsidePage<{ orderedCacheIds: number[] }>(
    page,
    "/tours/plan",
    "POST",
    { cacheIds: caches.map((c) => c.id), timePerCacheMinutes: 3 },
  );
  const stops = plan.orderedCacheIds.length;
  expect(stops).toBeGreaterThan(1);
  await apiOutsidePage(page, "/tours", "POST", { name: TOUR, plan });
  // No usual map: its colors can't be taken for the saved one's.
  await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
  await page.route("https://demotiles.maplibre.org/font/**", (r) => r.abort());
  await storeBeforeOpening(page, {
    "planner-settings": { version: 2, center: MIDDLE },
  });
  await page.addInitScript(() =>
    localStorage.setItem("gctp:ui:sheet-snap", JSON.stringify("peek")),
  );
  await page.goto("/tours");
  await page
    .locator(".tours-list__item")
    .filter({ hasText: TOUR })
    .getByRole("button", { name: "Open" })
    .click({ timeout: 15_000 });
  await expectTourDrawn(page, stops, 20_000);
  await page.waitForFunction(() => !(window as any).__gctp.map.isMoving());
  return stops;
}

const row = (page: Page) => page.locator(".saved-map");
const button = (page: Page, name: string) =>
  row(page).getByRole("button", { name, exact: true });
const view = (page: Page) =>
  page.evaluate(() => {
    const map = (window as any).__gctp.map;
    return [map.getCenter().toArray(), map.getZoom()];
  });
/** The maps on this device: two entries each. */
const entries = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const open = indexedDB.open("gctp-maps", 1);
        open.onsuccess = () => {
          const count = open.result
            .transaction("maps")
            .objectStore("maps")
            .count();
          count.onsuccess = () => {
            open.result.close();
            resolve(count.result);
          };
        };
      }),
  );

for (const [size, use] of [
  ["desktop", { viewport: { width: 1280, height: 800 } }],
  [
    "phone",
    { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true },
  ],
] as const) {
  test.describe(size, () => {
    test.use({ ...use, contextOptions: { reducedMotion: "reduce" } });

    test("a saved map takes over offline, also after a reload, and goes back online", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await serveMap(page.context());
      const stops = await openTour(page);

      await button(page, "Save map offline").click();
      await expect(row(page)).toContainText(/Offline map · \d+ MB · /);
      await expect(row(page)).toBeInViewport({ ratio: 1 });
      expect(await partWater(page)).toBe(0);

      const before = await view(page);
      await goOffline(page);
      await expect(row(page)).toContainText("Offline map, less detail");
      await expect(button(page, "Refresh")).toHaveCount(0);
      await expect.poll(() => partWater(page)).toBeGreaterThan(0.7);
      await expectTourDrawn(page, stops, 10_000);
      expect(await view(page)).toEqual(before);
      await expectMapCredit(page);
      await expect(page.locator(".map-view")).toContainText("OpenFreeMap");
      if (size === "desktop") await auditScreen(page, "tour-saved-map-offline");
      else {
        const { violations } = await axeFindings(page);
        expect(violations.filter((f) => !knownIssue(f))).toEqual([]);
        const small = await touchFindings(page);
        expect(small.filter((f) => f.element.includes("saved-map"))).toEqual(
          [],
        );
      }

      await page.reload();
      await knowsConnection(page, false);
      await expect
        .poll(() => partWater(page), { timeout: 20_000 })
        .toBeGreaterThan(0.7);
      await expectTourDrawn(page, stops, 10_000);

      await goOnline(page);
      await expect(row(page)).toContainText("Offline map ·");
      await expect.poll(() => partWater(page)).toBe(0);
      await expectTourDrawn(page, stops, 10_000);
    });
  });
}

test("not saved: offline the map stays as it is, and says so", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await serveMap(page.context());
  const stops = await openTour(page);
  await goOffline(page);
  await expect(row(page)).toHaveText("This tour has no offline map.");
  await expect(row(page).getByRole("button")).toHaveCount(0);
  await expectTourDrawn(page, stops, 10_000);
  expect(await partWater(page)).toBe(0);
});

test("a weak signal: cancel while it hangs, an error, trying again, and a failed refresh", async ({
  page,
}) => {
  test.setTimeout(90_000);
  let n = 0;
  let answer: (route: Route) => unknown = () => {}; // never
  await serveMap(page.context(), (r: Route) =>
    ++n % 5 === 0 ? answer(r) : sendTile(r),
  );
  await openTour(page);

  await button(page, "Save map offline").click();
  await expect(row(page)).toContainText(/Saving map… [1-9]\d?%/);
  // The same button, so the keyboard stays where it is.
  await button(page, "Cancel").focus();
  await page.keyboard.press("Enter");
  await expect(button(page, "Save map offline")).toBeFocused();
  await expect(row(page)).toHaveText("Save map offline");

  answer = (r) => r.abort();
  await button(page, "Save map offline").click();
  await expect(row(page)).toContainText("Saving failed.");
  expect(await entries(page)).toBe(0);

  answer = sendTile;
  await button(page, "Retry").click();
  await expect(row(page)).toContainText("Offline map ·");
  expect(await entries(page)).toBe(2);

  answer = (r) => r.abort();
  await button(page, "Refresh").click();
  await expect(row(page)).toContainText(
    "Refresh failed. The old map is still saved.",
  );
  expect(await entries(page)).toBe(2);

  answer = sendTile;
  await button(page, "Retry").click();
  await expect(row(page)).toContainText("Offline map ·");
  expect(await entries(page)).toBe(2);

  await button(page, "Remove").click();
  await expect(button(page, "Save map offline")).toBeVisible();
  expect(await entries(page)).toBe(0);
});

test("graphics that come back after the connection bring the usual map", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await serveMap(page.context());
  const stops = await openTour(page);
  await button(page, "Save map offline").click();
  await expect(row(page)).toContainText("Offline map ·");
  await goOffline(page);
  await expect.poll(() => partWater(page)).toBeGreaterThan(0.7);

  await page.evaluate(() => {
    const { map } = (window as any).__gctp;
    const gl = map.getCanvas().getContext("webgl2");
    const context = gl.getExtension("WEBGL_lose_context");
    // In the background the app doesn't build a new map after 1.5 seconds.
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    (window as any).restoreGraphics = () => context.restoreContext();
    context.loseContext();
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        delete (document as any).visibilityState;
        resolve();
      }, 2_000),
    );
  });
  expect(await page.evaluate(() => (window as any).__gctp.map.style)).toBe(
    null,
  );
  await goOnline(page);
  await expect(row(page)).toContainText("Offline map ·");
  await page.evaluate(() => (window as any).restoreGraphics());

  await expectTourDrawn(page, stops, 10_000);
  const left = await page.evaluate(() =>
    (window as any).__gctp.map
      .getLayersOrder()
      .filter((id: string) => id.startsWith("saved-map-")),
  );
  expect(left).toEqual([]);
});

/**
 * In a real browser: the unit tests' database doesn't undo a write. The browser
 * throws like this when it has no memory left to copy the tiles.
 */
test("a map that can't be stored whole isn't stored at all", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await serveMap(page.context());
  await openTour(page);
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (value, key) {
      if (value instanceof Map) throw new DOMException("", "DataCloneError");
      return put.call(this, value, key);
    };
  });
  await button(page, "Save map offline").click();
  await expect(row(page)).toContainText("Saving failed.");
  expect(await entries(page)).toBe(0);
});

test("deleting the tour takes its map off the device", async ({ page }) => {
  test.setTimeout(90_000);
  await serveMap(page.context());
  await openTour(page);
  await button(page, "Save map offline").click();
  await expect(row(page)).toContainText("Offline map ·");
  expect(await entries(page)).toBe(2);

  await page.goto("/tours");
  page.on("dialog", (d) => void d.accept());
  await page
    .locator(".tours-list__item")
    .filter({ hasText: TOUR })
    .getByRole("button", { name: /Delete/ })
    .click();
  await expect(page.getByText("No saved tours yet.")).toBeVisible();
  await expect.poll(() => entries(page)).toBe(0);
});
