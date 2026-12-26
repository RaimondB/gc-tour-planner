// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { importFiles } from "./import-files.js";
import { store } from "./stored-settings.js";

/**
 * Draw your own area (ADR-0048): in Pick a cluster, drawing a lasso on the map
 * makes the caches inside it a candidate that plans like a cluster, and the
 * area survives a reload.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "smoke-pq.gpx");
const CENTER: [number, number] = [5.1214, 52.0907];
/** A ring around the fixture's three caches. */
const RING: [number, number][] = [
  [5.114, 52.086],
  [5.122, 52.084],
  [5.131, 52.088],
  [5.131, 52.096],
  [5.121, 52.097],
  [5.113, 52.092],
];

async function drawnRing(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const map = (window as any).__gctp.map;
    const src = map.getSource("gctp-drawn-area");
    if (!src) return 0;
    const data = await src.getData();
    return data.features.length;
  });
}

/**
 * Drag the mouse along RING (closing it), as a finger or pen would. In few
 * steps: each one waits until the map, drawn in software, shows the stroke.
 */
async function drawLasso(page: Page): Promise<void> {
  const pts = await page.evaluate((ring) => {
    const map = (window as any).__gctp.map;
    const box = map.getCanvas().getBoundingClientRect();
    return ring.map((ll) => {
      const p = map.project(ll);
      return { x: box.x + p.x, y: box.y + p.y };
    });
  }, RING);
  await page.mouse.move(pts[0]!.x, pts[0]!.y);
  await page.mouse.down();
  for (const p of [...pts.slice(1), pts[0]!])
    await page.mouse.move(p.x, p.y, { steps: 2 });
  await page.mouse.up();
}

test("draw an area, plan it, and keep it across a reload", async ({ page }) => {
  await page.goto("/");
  await store(page, {
    "planner-settings": { version: 2, center: CENTER },
    "ui:active-step": '"caches"',
    "drawn-area": null,
  });
  await page.reload();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await importFiles(page, FIXTURE);

  await page.getByRole("button", { name: /Pick a cluster/ }).click();
  await page
    .locator(".command-panel")
    .getByRole("button", { name: "Draw an area" })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "let go to finish" }),
  ).toBeVisible();
  await page.waitForFunction(
    () => !(window as any).__gctp.map.isMoving(),
    null,
    { timeout: 10_000 },
  );
  await drawLasso(page);

  const card = page.getByRole("region", { name: "Your area" });
  await expect(card).toContainText("3 caches", { timeout: 15_000 });
  await expect.poll(() => drawnRing(page)).toBe(1);

  await card.getByRole("button", { name: "Plan your area" }).click();
  await expect(page.getByRole("heading", { name: "Planned loop" })).toBeVisible(
    { timeout: 20_000 },
  );
  // The area stays drawn under its plan.
  await expect.poll(() => drawnRing(page)).toBe(1);

  // Kept in this browser: back in Pick a cluster after a reload.
  await store(page, { "ui:active-step": '"clusters"' });
  await page.reload();
  await expect(page.getByRole("region", { name: "Your area" })).toContainText(
    "3 caches",
    { timeout: 20_000 },
  );
  await page
    .getByRole("region", { name: "Your area" })
    .getByRole("button", { name: "Clear" })
    .click();
  await expect(
    page
      .locator(".command-panel")
      .getByRole("button", { name: "Draw an area" }),
  ).toBeVisible();
  await expect.poll(() => drawnRing(page)).toBe(0);
});
