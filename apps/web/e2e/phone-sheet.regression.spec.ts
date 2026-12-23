// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test, type Page } from "@playwright/test";

/**
 * Regression (cognitive walkthrough, 2026-12-23): on a phone the bottom sheet's
 * "Expand panel" button closed the sheet instead of expanding it. The grab bar
 * captures the pointer for dragging and treats a tap as open/close, so the
 * button's own click never ran. A new user with no caches also only saw a
 * disabled "Find clusters" at the sheet's first stop, with no way to import.
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

/** Somewhere at sea: no caches from any fixture are near it. */
const EMPTY_CENTER: [number, number] = [3.0, 54.5];

async function start(page: Page, center?: [number, number]): Promise<void> {
  await page.goto("/");
  await page.evaluate((c) => {
    localStorage.setItem("gctp:ui:active-step", JSON.stringify("caches"));
    localStorage.setItem("gctp:ui:sheet-snap", JSON.stringify("peek"));
    if (c) {
      localStorage.setItem(
        "gctp:planner-settings",
        JSON.stringify({ version: 2, center: c }),
      );
    }
  }, center ?? null);
  await page.reload();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
}

test("Expand panel opens the sheet one stop at a time", async ({ page }) => {
  await start(page);
  const sheet = page.locator(".command-panel");
  await expect(sheet).toHaveAttribute("data-snap", "peek");

  await page.getByRole("button", { name: "Expand panel" }).tap();
  await expect(sheet).toHaveAttribute("data-snap", "half");

  await page.getByRole("button", { name: "Expand panel" }).tap();
  await expect(sheet).toHaveAttribute("data-snap", "full");

  // At the top stop the same button folds the sheet away.
  await page.getByRole("button", { name: "Close panel" }).tap();
  await expect(sheet).toHaveAttribute("data-snap", "closed");

  await page.getByRole("button", { name: "Open panel" }).tap();
  await expect(sheet).toHaveAttribute("data-snap", "peek");

  // A tap on the bar itself still toggles closed/open.
  await sheet.locator(".command-panel__grip-label").tap();
  await expect(sheet).toHaveAttribute("data-snap", "closed");
});

test("with no caches around, the sheet's first stop offers Import caches", async ({
  page,
}) => {
  await start(page, EMPTY_CENTER);
  const peek = page.locator(".command-panel__peek");
  await expect(peek).toContainText("0 caches in radius", { timeout: 15_000 });

  await peek.getByRole("button", { name: "Import caches" }).tap();
  await expect(page.getByRole("dialog", { name: "Your caches" })).toBeVisible();
});
