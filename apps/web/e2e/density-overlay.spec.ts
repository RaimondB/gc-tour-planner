// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { importFiles } from "./import-files.js";

/**
 * Cache-density overlay (ADR-0050, FR-M17): H3 hexagons numbered with the
 * caches a short walk reaches, chosen from the map's overlay menu — one
 * hexagon overlay at a time, remembered on the device. The fixture is eight
 * caches within ~300 m.
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "density-pq.gpx");
const CENTER: [number, number] = [5.3875, 52.1562];

async function start(page: Page): Promise<void> {
  await page.goto("/");
  await page.evaluate((center) => {
    localStorage.setItem(
      "gctp:planner-settings",
      JSON.stringify({ version: 2, center }),
    );
    localStorage.setItem("gctp:ui:active-step", JSON.stringify("caches"));
    localStorage.removeItem("gctp:drawn-area");
    localStorage.removeItem("gctp:map-overlay");
    localStorage.removeItem("gctp:show-data-age");
  }, CENTER);
  await page.reload();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
}

async function chooseOverlay(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: "Map overlay" }).click();
  await page
    .getByRole("menuitemradio", { name: new RegExp(`^${name}`) })
    .click();
}

test("cache density shows the hotspot, one overlay at a time, remembered", async ({
  page,
}) => {
  await start(page);
  await importFiles(page, FIXTURE);

  const grid = page.waitForResponse(
    (r) => r.url().includes("/tours/density-grid") && r.ok(),
  );
  await chooseOverlay(page, "Cache density");
  const body = (await (await grid).json()) as {
    cells: { h3: string; count: number; band: string }[];
  };
  expect(Math.max(...body.cells.map((c) => c.count))).toBeGreaterThanOrEqual(8);

  const density = page.getByRole("region", { name: "Cache density" });
  const dataAge = page.getByRole("region", { name: "Data age" });
  await expect(density).toBeVisible();
  await expect(dataAge).toHaveCount(0);

  // Choosing data age replaces it.
  await chooseOverlay(page, "Data age");
  await expect(dataAge).toBeVisible();
  await expect(density).toHaveCount(0);

  await page.reload();
  await expect(dataAge).toBeVisible({ timeout: 15_000 });

  await chooseOverlay(page, "No overlay");
  await expect(dataAge).toHaveCount(0);
  await page.getByRole("button", { name: "Map overlay" }).click();
  await expect(
    page.getByRole("menuitemradio", { name: /^No overlay/ }),
  ).toHaveAttribute("aria-checked", "true");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });
  test("the overlay menu turns on cache density", async ({ page }) => {
    await start(page);
    await chooseOverlay(page, "Cache density");
    await expect(
      page.getByRole("region", { name: "Cache density" }),
    ).toBeVisible();
  });
});
