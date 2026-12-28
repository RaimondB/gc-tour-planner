// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { importBeforeOpening } from "./import-files.js";
import { storeBeforeOpening } from "./stored-settings.js";

/**
 * A search or plan that fails without the app knowing that it is offline says
 * so where the user is looking (FR-T22): it used to be below the visible part
 * of the panel. Which message goes where is in `App.planning.test.tsx`.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const AT = [
  [5.1214, 52.0907],
  [5.125, 52.093],
  [5.118, 52.0885],
  [5.1235, 52.0885],
] as const;

function gpx(): string {
  const wpts = AT.map(
    ([lng, lat], i) => `
  <wpt lat="${lat}" lon="${lng}">
    <name>GCEXMP${i + 1}</name>
    <groundspeak:cache id="${980 + i}" available="True" archived="False">
      <groundspeak:name>Example ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP plan fails</name>
  <time>${new Date().toISOString()}</time>${wpts.join("")}
</gpx>`;
}

const PLAN = "**/api/tours/plan";

const SEARCH = "**/api/tours/clusters";

const saysNotPlanned = (page: Page) => saysInView(page, "Not planned.");
const saysSearchFailed = (page: Page) => saysInView(page, "Search failed.");

async function saysInView(page: Page, what: string): Promise<void> {
  const message = page.getByRole("alert");
  await expect(message).toHaveText(
    `${what} Check your connection and try again.`,
  );
  await expect(message).toBeInViewport({ ratio: 1 });
  // In the viewport is not enough: a panel may cover it.
  expect(
    await message.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2) === el;
    }),
  ).toBe(true);
  await expect(page.getByText("Failed to fetch")).toHaveCount(0);
}

for (const [device, use] of [
  [
    "a phone",
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  ],
  ["a desktop", { viewport: { width: 1280, height: 800 } }],
] as const) {
  test.describe(`on ${device}`, () => {
    test.use(use);

    test("a search or plan that fails says so in view, and isn't sent again", async ({
      page,
    }, testInfo) => {
      const file = testInfo.outputPath("one-group.gpx");
      writeFileSync(file, gpx());
      await importBeforeOpening(page, file);
      await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
      await storeBeforeOpening(page, {
        "planner-settings": {
          version: 2,
          center: AT[0],
          profile: { advanced: { minClusterSize: 2 } },
        },
        "ui:active-step": '"caches"',
      });
      let sent = 0;
      page.on("request", (r) => {
        if (r.url().endsWith("/api/tours/plan")) sent++;
      });
      await page.goto("/");
      const pickStep = page.getByRole("button", { name: /Pick a cluster/ });
      await expect(pickStep).toBeEnabled({ timeout: 15_000 });
      await pickStep.click();
      const peek = page.locator(".command-panel__peek");
      const discover = peek.getByRole("button", { name: "Discover clusters" });
      await page.route(SEARCH, (r) => r.abort());
      await discover.click();
      await saysSearchFailed(page);
      await page.unroute(SEARCH);
      await discover.click();
      const cards = page.getByRole("option");
      await expect(cards).toHaveCount(1, { timeout: 30_000 });
      await expect(page.getByRole("alert")).toHaveCount(0);

      // Other settings: the clusters may be out of date. On a phone this button
      // is in the closed part of the panel.
      await page
        .getByRole("button", { name: "More distance" })
        .dispatchEvent("click");
      const again = peek.getByRole("button", { name: "Re-discover" });
      await page.route(SEARCH, (r) => r.fulfill({ status: 503, body: "down" }));
      await again.click();
      await saysSearchFailed(page);
      await expect(cards).toHaveCount(1);
      await page.unroute(SEARCH);
      await again.click();
      await expect(again).toBeHidden({ timeout: 30_000 });
      await expect(page.getByRole("alert")).toHaveCount(0);

      const plan = peek.getByRole("button", { name: /^Plan cluster #1/ });
      await expect(plan).toBeEnabled({ timeout: 30_000 });

      await page.route(PLAN, (r) => r.abort());
      await plan.click();
      await saysNotPlanned(page);
      await page.unroute(PLAN);
      await plan.click();
      const stats = peek.locator(".tour-peek__stats");
      await expect(stats).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("alert")).toHaveCount(0);
      const tour = await stats.innerText();

      await page.route(PLAN, (r) => r.fulfill({ status: 503, body: "down" }));
      await peek.getByRole("button", { name: "Replan" }).click();
      await saysNotPlanned(page);
      await expect(stats).toHaveText(tour);
      await page.unroute(PLAN);

      // The connection goes and comes back: only the user tries again.
      await page.context().setOffline(true);
      await expect(page.locator(".offline-banner")).toBeInViewport({
        timeout: 20_000,
      });
      await page.context().setOffline(false);
      await expect(page.locator(".offline-banner")).toBeHidden({
        timeout: 15_000,
      });
      await saysNotPlanned(page);
      expect(sent).toBe(3);
    });
  });
}
