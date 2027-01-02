// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./account.js";
import { goOffline, goOnline } from "./connection.js";
import { importBeforeOpening } from "./import-files.js";
import { sendTile, serveMap } from "./map-server.mjs";
import { apiOutsidePage } from "./saved-tours.js";
import { auditScreen } from "./ux-audit.js";

/**
 * The list of My Tours: offline maps per tour (FR-W9), and Sort and Show that are
 * remembered (FR-P2.7). Every failure and text, and what another account sees, is
 * in the unit tests.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const FIXTURE = fileURLToPath(
  new URL("./fixtures/smoke-pq.gpx", import.meta.url),
);
const [NEW, OLD] = ["E2E newest tour", "E2E oldest tour"];

/** Two saved tours over the same caches, and the list open. */
async function openList(page: Page): Promise<void> {
  await importBeforeOpening(page, FIXTURE);
  const { caches } = await apiOutsidePage<{ caches: { id: number }[] }>(
    page,
    "/caches?lng=5.1214&lat=52.0907&radiusM=2000",
  );
  const plan = await apiOutsidePage(page, "/tours/plan", "POST", {
    cacheIds: caches.map((c) => c.id),
    timePerCacheMinutes: 3,
  });
  for (const name of [OLD, NEW])
    await apiOutsidePage(page, "/tours", "POST", { name, plan });
  await page.goto("/tours");
  await expect(tour(page, NEW)).toBeVisible({ timeout: 15_000 });
}

const tour = (page: Page, name: string) =>
  page.locator(".tours-list__item").filter({ hasText: name });
const map = (page: Page, name: string) =>
  tour(page, name).locator(".tours-list__map");
const choice = (page: Page, name: string | RegExp) =>
  page.locator(".tours-sort").getByRole("button", { name });

for (const [size, use] of [
  ["desktop", { viewport: { width: 1280, height: 800 } }],
  [
    "phone",
    { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true },
  ],
] as const) {
  test.describe(size, () => {
    test.use({ ...use, contextOptions: { reducedMotion: "reduce" } });

    test("save two maps from the list, find them offline, and remove them", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      // The first map hangs until the test lets it go on.
      let held: Route[] | null = [];
      await serveMap(page.context(), (r: Route) =>
        held ? void held.push(r) : sendTile(r),
      );
      await openList(page);
      await expect(choice(page, /^Offline map/)).toHaveCount(0);

      await map(page, NEW).getByRole("button").click();
      await expect(map(page, NEW)).toHaveText(/^Saving map… \d+%Cancel$/);
      await map(page, OLD).getByRole("button").click();
      await expect(map(page, OLD)).toHaveText("Waiting to save…Cancel");
      await auditScreen(page, `my-tours-maps-saving-${size}`);

      // Another page doesn't stop them.
      await page.getByRole("link", { name: /Back to planner/ }).click();
      await expect(page.locator(".map-view")).toBeVisible();
      await page.goBack();
      await expect(map(page, OLD)).toHaveText("Waiting to save…Cancel");
      const waiting = held;
      held = null;
      for (const r of waiting) await sendTile(r);
      await expect(map(page, NEW)).toHaveText("Offline mapRemove");
      await expect(map(page, OLD)).toHaveText("Offline mapRemove");

      await page.reload();
      await choice(page, "Offline map (2)").click();
      await goOffline(page);
      await auditScreen(page, `my-tours-maps-offline-${size}`);
      const wide = () =>
        page
          .locator(".tours-page")
          .evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(await wide()).toBe(0);

      const answers = [false, true, true];
      const asked: string[] = [];
      page.on("dialog", (d) => {
        asked.push(d.message());
        return answers.shift() ? d.accept() : d.dismiss();
      });
      const remove = (name: string) =>
        map(page, name).getByRole("button", {
          name: `Remove offline map of ${name}`,
        });
      await remove(NEW).click();
      await expect(map(page, NEW)).toHaveText("Offline mapRemove");
      await remove(NEW).press("Enter");
      await expect(tour(page, NEW)).toHaveCount(0);
      await expect(
        tour(page, OLD).getByRole("button", { name: "Open" }),
      ).toBeFocused();
      await remove(OLD).press("Enter");
      await expect(page.getByText("No tour has an offline map.")).toBeVisible();
      await expect(choice(page, "Offline map (0)")).toBeFocused();
      expect(new Set(asked)).toEqual(
        new Set([
          "Remove this offline map? Saving it again needs a connection.",
        ]),
      );

      await choice(page, /^All/).click();
      await expect(map(page, NEW)).toHaveCount(0);
      await goOnline(page);
      await expect(map(page, NEW)).toHaveText("Save map offline");
    });
  });
}

test("a reload stops the saving, and a double tap doesn't", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await serveMap(page.context(), () => {}); // never
  await openList(page);
  await map(page, NEW).getByRole("button").dblclick();
  await expect(map(page, NEW)).toHaveText(/^Saving map…/);
  await page.reload();
  await expect(map(page, NEW)).toHaveText("Save map offline");
});

test("the connection goes while saving: the list keeps saying that it failed", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await serveMap(page.context(), (r: Route) => r.abort());
  await openList(page);
  await map(page, NEW).getByRole("button").click();
  await expect(map(page, NEW)).toHaveText("Saving failed.Retry");
  await goOffline(page);
  await expect(map(page, NEW)).toHaveText("Saving failed.");
  await expect(map(page, OLD)).toHaveCount(0);
});

test("a map saved or removed in another tab shows on coming back", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  await serveMap(context);
  await openList(page);
  const other = await context.newPage();
  await other.goto("/tours");
  await map(other, NEW).getByRole("button").click();
  await expect(map(other, NEW)).toHaveText("Offline mapRemove");
  // The browser tests show every tab as visible, so the event stands in.
  await page.evaluate(
    () => void document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(map(page, NEW)).toHaveText("Offline mapRemove");
});

test("Sort and Show stay as they were left; a new tour is in sight", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ longitude: 5.12, latitude: 52.09 });
  await openList(page);
  await expect(page).toHaveURL(/\/tours$/);
  await choice(page, /^To do/).click();
  await choice(page, /Nearest/).click();
  const chosen = async (show: RegExp, sort: RegExp) => {
    for (const name of [show, sort])
      await expect(choice(page, name)).toHaveAttribute("aria-pressed", "true");
  };
  await chosen(/^To do/, /Nearest/);
  await expect(page.getByText(/ away$/).first()).toBeVisible();

  await tour(page, NEW).getByRole("button", { name: "Open" }).click();
  await expect(page.locator(".map-view")).toBeVisible();
  await page.goBack();
  await chosen(/^To do/, /Nearest/);
  await page.close();

  // As after closing the app.
  page = await context.newPage();
  await page.goto("/tours");
  await chosen(/^To do/, /Nearest/);

  // Saving a new tour goes here with this address.
  await page.goto("/tours?show=all");
  await chosen(/^All/, /Nearest/);
  await expect(page).toHaveURL(/\/tours$/);
  // An old link.
  await page.goto("/tours?walked=yes");
  await chosen(/^Done/, /Nearest/);
  await expect(page.getByText("None of your tours is done yet.")).toBeVisible();
  // It has no tours, so the next time the list is there.
  await page.reload();
  await chosen(/^All/, /Nearest/);
});
