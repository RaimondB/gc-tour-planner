// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { importBeforeOpening } from "./import-files.js";
import { storeBeforeOpening } from "./stored-settings.js";

/**
 * The found clusters and the unsaved tour are still there after a visit to My
 * Tours (FR-T22). On a phone, where the picked cluster can also be out of sight
 * in the row of cards. The rules around it are in `App.planning.test.tsx`.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

/** Two groups of caches, too far apart to be one cluster. */
const GROUPS = [
  [
    [5.1214, 52.0907],
    [5.125, 52.093],
    [5.118, 52.0885],
    [5.1235, 52.0885],
  ],
  [
    [5.16, 52.1107],
    [5.1636, 52.113],
    [5.1566, 52.1085],
  ],
] as const;

function gpx(): string {
  const wpts = GROUPS.flat().map(
    ([lng, lat], i) => `
  <wpt lat="${lat}" lon="${lng}">
    <name>GCLMR0${i + 1}</name>
    <groundspeak:cache id="${970 + i}" available="True" archived="False">
      <groundspeak:name>Leave and return ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP leave and return</name>
  <time>${new Date().toISOString()}</time>${wpts.join("")}
</gpx>`;
}

test.use({
  viewport: { width: 412, height: 915 },
  hasTouch: true,
  isMobile: true,
  contextOptions: { reducedMotion: "reduce" },
});

/** Where the map ends up, once it shows the tour and stopped moving. */
function restingView(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ zoom: number; lng: number; lat: number }>((resolve) => {
        let last = "";
        let since = 0;
        const timer = setInterval(() => {
          const map = window.__gctp?.map;
          if (!map?.getLayer("gctp-tour-stops-circle")) return;
          const { lng, lat } = map.getCenter();
          const now = [map.getZoom(), lng, lat].join();
          if (now !== last) {
            last = now;
            since = performance.now();
          } else if (performance.now() - since > 1500) {
            clearInterval(timer);
            resolve({ zoom: map.getZoom(), lng, lat });
          }
        }, 50);
      }),
  );
}

test("the clusters and the unsaved tour survive a visit to My Tours", async ({
  page,
}, testInfo) => {
  const file = testInfo.outputPath("two-groups.gpx");
  writeFileSync(file, gpx());
  await importBeforeOpening(page, file);
  await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
  await storeBeforeOpening(page, {
    "planner-settings": {
      version: 2,
      center: GROUPS[0][0],
      profile: { advanced: { minClusterSize: 2 } },
    },
    "ui:active-step": '"caches"',
  });
  await page.goto("/");

  const pickStep = page.getByRole("button", { name: /Pick a cluster/ });
  await expect(pickStep).toBeEnabled({ timeout: 15_000 });
  await pickStep.click();
  const peek = page.locator(".command-panel__peek");
  await peek.getByRole("button", { name: "Discover clusters" }).click();
  const cards = page.getByRole("option");
  await expect(cards).toHaveCount(2, { timeout: 30_000 });
  await cards.nth(1).locator(".cluster-card__main").click();
  await peek.getByRole("button", { name: /^Plan cluster #2/ }).click();
  const stats = peek.locator(".tour-peek__stats");
  await expect(stats).toBeVisible({ timeout: 30_000 });
  const tour = await stats.innerText();
  const openedAt = await page.evaluate(() => performance.timeOrigin);
  await restingView(page);
  await page.evaluate(() => window.__gctp!.map!.jumpTo({ zoom: 13 }));
  const view = await restingView(page);

  await page.getByRole("link", { name: "My tours" }).click();
  await expect(page.getByRole("heading", { name: "My tours" })).toBeVisible();
  await page.getByRole("link", { name: "← Back to planner" }).click();

  await expect(stats).toHaveText(tour);
  const viewAfter = await restingView(page);
  expect(viewAfter.zoom, "the map is as it was left").toBeCloseTo(view.zoom, 3);
  expect(viewAfter.lng).toBeCloseTo(view.lng, 4);
  expect(viewAfter.lat).toBeCloseTo(view.lat, 4);
  await expect(peek.getByRole("button", { name: /Save tour/ })).toBeEnabled();
  await pickStep.click();
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(cards.nth(1)).toBeInViewport({ ratio: 0.9 });
  await expect(
    peek.getByRole("button", { name: /^Plan cluster #2/ }),
  ).toBeEnabled();
  expect(
    await page.evaluate(() => performance.timeOrigin),
    "the page was never reloaded",
  ).toBe(openedAt);
});
