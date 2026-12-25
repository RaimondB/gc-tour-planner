// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { importFiles } from "./import-files.js";
import { deleteTours } from "./saved-tours.js";

/**
 * Draw your own area (ADR-0048): in Pick a cluster, drawing a lasso on the map
 * makes the caches inside it a candidate that plans like a cluster, and the
 * area survives a reload.
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "smoke-pq.gpx");
const CENTER: [number, number] = [5.1214, 52.0907];
const TOUR_NAME = "E2E saved tours on map";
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

/** Drag the mouse along RING (closing it), as a finger or pen would. */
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
    await page.mouse.move(p.x, p.y, { steps: 8 });
  await page.mouse.up();
}

test("draw an area, plan it, and keep it across a reload", async ({ page }) => {
  // A tour left by another spec would hold two of the three caches. Before the
  // page opens: it keeps the list it has loaded.
  await deleteTours(page, (name) => name === TOUR_NAME);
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

  // Kept on this device: back in Pick a cluster after a reload.
  await page.evaluate(() =>
    localStorage.setItem("gctp:ui:active-step", JSON.stringify("clusters")),
  );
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
