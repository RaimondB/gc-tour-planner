// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { importFiles, openYourCaches } from "./import-files.js";

/**
 * "Your caches" + data freshness (ADR-0049, FR-I22): importing lives in its
 * own panel, and stale data in the planned area is signalled where it's used.
 * The smoke fixture is a Pocket Query generated on 2026-05-24 — long stale.
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "smoke-pq.gpx");
const CENTER: [number, number] = [5.1214, 52.0907];

async function start(page: Page): Promise<void> {
  await page.goto("/");
  await page.evaluate((center) => {
    localStorage.setItem(
      "gctp:planner-settings",
      JSON.stringify({ version: 2, center }),
    );
    localStorage.setItem("gctp:ui:active-step", JSON.stringify("caches"));
    localStorage.removeItem("gctp:drawn-area");
  }, CENTER);
  await page.reload();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
}

test("stale cache data is signalled, and Update opens Your caches", async ({
  page,
}) => {
  await start(page);
  // Import lives in the panel, not in Find caches.
  await expect(page.locator(".command-panel .dropzone")).toHaveCount(0);
  await importFiles(page, FIXTURE);

  const note = page.getByRole("note", { name: "Data may be out of date" });
  await expect(note).toContainText(/Cache data here is up to \d+ days old/, {
    timeout: 15_000,
  });
  await expect(note).toContainText(/\d+ of \d+ not updated in 7 days/);
  await expect(
    page
      .getByRole("button", { name: /^Your caches/ })
      .filter({ visible: true }),
  ).toHaveAccessibleName(/out of date/);

  await note.getByRole("button", { name: "Update" }).click();
  const panel = page.getByRole("dialog", { name: "Your caches" });
  await expect(panel.getByRole("region", { name: "Caches" })).toContainText(
    /Last import: .+ · \d+ caches/,
  );
  await expect(
    panel.getByRole("region", { name: "Adventure Labs" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });
  test("the header icon opens Your caches", async ({ page }) => {
    await start(page);
    const panel = await openYourCaches(page);
    await expect(panel.getByRole("region", { name: "Caches" })).toBeVisible();
  });
});
