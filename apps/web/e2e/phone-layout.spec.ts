// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { importBeforeOpening } from "./import-files.js";
import { storeBeforeOpening } from "./stored-settings.js";

/**
 * Phone layout: controls that fit side by side share a row instead of a row
 * each, and every one of them stays a full touch target (≥ 44 px tall). A
 * Pixel-7-wide screen; narrower phones may wrap a pair back onto two rows.
 *
 * Runs against the dev stack with `VITE_E2E=1`. The map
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

/** Rounding of positions, in px. */
const MARGIN = 1;

/**
 * All on one row, side by side, none sticking out of that row or the screen,
 * each at least the tap height. The row is the closest element around them all.
 */
async function expectOneRow(...items: Locator[]): Promise<void> {
  for (const item of items) await expect(item).toBeVisible();
  // One reading for all: each one waits until the browser has drawn the map.
  const elements = await Promise.all(items.map((i) => i.elementHandle()));
  const { row, boxes } = await items[0]!.page().evaluate((els) => {
    const box = (el: Element) => {
      const { left, right, top, height } = el.getBoundingClientRect();
      return { left, right, top, height };
    };
    let around = els[0]!.parentElement!;
    while (!els.every((el) => around.contains(el)))
      around = around.parentElement!;
    return { row: box(around), boxes: els.map((el) => box(el!)) };
  }, elements);
  const screen = { left: 0, right: items[0]!.page().viewportSize()!.width };
  for (const b of boxes) {
    expect(b.height, "tap height").toBeGreaterThanOrEqual(TAP_MIN);
    expect(Math.abs(b.top - boxes[0]!.top), "same row").toBeLessThan(2);
    for (const [name, area] of Object.entries({ screen, row })) {
      expect(b.left, `left edge of the ${name}`).toBeGreaterThanOrEqual(
        area.left - MARGIN,
      );
      expect(b.right, `right edge of the ${name}`).toBeLessThanOrEqual(
        area.right + MARGIN,
      );
    }
  }
  boxes.sort((a, b) => a.left - b.left);
  for (let i = 1; i < boxes.length; i++)
    expect(boxes[i]!.left, "no overlap").toBeGreaterThanOrEqual(
      boxes[i - 1]!.right - MARGIN,
    );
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
  const chips = radius.getByRole("button");
  await expect(chips.nth(1), "at least two radius chips").toBeVisible();
  await expectOneRow(...(await chips.all()));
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
