// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { importBeforeOpening } from "./import-files.js";
import { storeBeforeOpening } from "./stored-settings.js";

/**
 * Phone layout: controls that fit side by side share a row instead of a row
 * each, and every one of them stays a full touch target (≥ 44 px tall). A
 * Pixel-7-wide screen; narrower phones may wrap a pair back onto two rows.
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`. The map
 * moves without animation and has no background: drawing it in software takes
 * most of the time on a busy machine, and every tap waits for it.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "smoke-pq.gpx");
const TAP_MIN = 44;

test.use({
  viewport: { width: 412, height: 915 },
  hasTouch: true,
  isMobile: true,
  contextOptions: { reducedMotion: "reduce" },
});

/** All on one row, none overflowing it, each at least the tap height. */
async function expectOneRow(...items: Locator[]): Promise<void> {
  for (const item of items) await expect(item).toBeVisible();
  // Together: each one waits until the browser has drawn the map.
  const boxes = await Promise.all(
    items.map(async (item) => (await item.boundingBox())!),
  );
  for (const b of boxes) {
    expect(b.height, "tap height").toBeGreaterThanOrEqual(TAP_MIN);
    expect(Math.abs(b.y - boxes[0]!.y), "same row").toBeLessThan(2);
  }
}

async function snapTo(page: Page, snap: string): Promise<void> {
  const sheet = page.locator(".command-panel");
  for (let i = 0; i < 4; i++) {
    const before = (await sheet.getAttribute("data-snap"))!;
    if (before === snap) return;
    await sheet.locator(".command-panel__grip-toggle").tap();
    await expect(sheet).not.toHaveAttribute("data-snap", before);
  }
  await expect(sheet).toHaveAttribute("data-snap", snap);
}

test("buttons share rows on a phone, at touch size", async ({ page }) => {
  // Steady work, but the software-drawn map makes it over 30 s on a busy machine.
  test.setTimeout(60_000);
  await importBeforeOpening(page, FIXTURE);
  await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
  await storeBeforeOpening(page, { "ui:active-step": '"caches"' });
  await page.addInitScript(() =>
    localStorage.setItem("gctp:ui:sheet-snap", JSON.stringify("peek")),
  );
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });

  // Find caches: the radius chips on one line, longitude beside latitude.
  await snapTo(page, "full");
  const body = page.locator(".command-panel__body");
  const radius = body.getByRole("group", { name: "Search radius" });
  await expectOneRow(...(await radius.getByRole("button").all()));
  await expectOneRow(
    body.getByRole("textbox", { name: "Longitude" }),
    body.getByRole("textbox", { name: "Latitude" }),
  );

  // Pick a cluster, before discovering: drawing sits beside Discover.
  await snapTo(page, "peek");
  await page.getByRole("button", { name: /Pick a cluster/ }).tap();
  const peek = page.locator(".command-panel__peek");
  await expectOneRow(
    peek.getByRole("button", { name: "Draw an area" }),
    peek.getByRole("button", { name: "Discover clusters" }),
  );

  // The profile's cache types sit in columns.
  await snapTo(page, "half");
  await body.getByRole("button", { name: /Edit profile/ }).tap();
  const panel = page.getByRole("dialog");
  const types = panel.locator(".check-grid").first().locator("label");
  await expectOneRow(types.nth(0), types.nth(1));
  await panel.getByRole("button", { name: "Advanced settings" }).tap();
  await panel
    .getByRole("slider", { name: /Min caches per cluster/ })
    .press("Home");
  await panel.getByRole("button", { name: "Use without saving" }).tap();

  await snapTo(page, "peek");
  await peek.getByRole("button", { name: "Discover clusters" }).tap();
  await peek.locator(".cluster-card__main").first().tap();
  await expectOneRow(
    peek.getByRole("button", { name: "Add Adventure Labs" }),
    peek.getByRole("button", { name: "Edit by hand" }),
  );

  await peek.getByRole("button", { name: /Plan cluster #/ }).tap();
  await expect(
    page.getByRole("heading", { name: "Planned loop" }),
  ).toBeAttached({ timeout: 15_000 });
  await expectOneRow(
    peek.getByRole("link", { name: "Navigate to parking" }),
    peek.getByRole("button", { name: "Follow on foot" }),
  );
  await expectOneRow(
    peek.getByRole("button", { name: /Save tour/ }),
    peek.getByRole("button", { name: "GPX track" }),
    peek.getByRole("button", { name: "GPX route" }),
  );
});
