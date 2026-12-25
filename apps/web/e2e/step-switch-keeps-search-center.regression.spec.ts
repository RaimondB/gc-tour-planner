// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { importFiles } from "./import-files.js";

/**
 * Regression (reported on UAT, 2026-12-12): going from "Pick a cluster" back
 * to "Find caches" put the map — and the search circle with it — somewhere
 * else than the search centre. The Find step's circle is a reticle pinned to
 * the map's centre, so returning to the step must bring the camera back onto
 * the committed search centre, and must not change that centre.
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "smoke-pq.gpx");

type LngLat = [number, number];

/**
 * Wait until the camera has stayed still for a moment. Sampled, not checked
 * twice: `isMoving()` reads false between an `easeTo` call and its first frame,
 * and a step change can frame twice (before and after the sheet settles).
 *
 * Polled with `page.evaluate`, not `waitForFunction`: the latter takes the
 * Promise an async predicate returns as truthy, so it resolved on the first
 * evaluation even when the answer was false — and measured mid-frame.
 */
async function cameraSettled(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const map = (window as any).__gctp?.map;
          if (!map?.getSource("gctp-search-center")) return false;
          if (!map.loaded()) return false;
          for (let i = 0; i < 12; i++) {
            if (map.isMoving()) return false;
            await new Promise((r) => setTimeout(r, 60));
          }
          return true;
        }),
      { timeout: 20_000, intervals: [250] },
    )
    .toBe(true);
}

async function storedCenter(page: Page): Promise<LngLat> {
  return page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("gctp:planner-settings") ?? "{}")
        .center as [number, number],
  );
}

/** The search-centre dot and the map's centre (waits for the dot's source). */
async function centres(page: Page): Promise<{ dot: LngLat; map: LngLat }> {
  let out: { dot: LngLat; map: LngLat } | null = null;
  await expect
    .poll(
      async () => {
        out = await page.evaluate(async () => {
          const map = (window as any).__gctp?.map;
          const src = map?.getSource("gctp-search-center");
          if (!src) return null;
          const data = await src.getData();
          const c = map.getCenter();
          return {
            dot: data.features[0].geometry.coordinates as [number, number],
            map: [c.lng, c.lat] as [number, number],
          };
        });
        return out !== null;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  return out!;
}

/** Same place within ~10 m; the bug moved the search area by far more. */
const TOL = 1e-4;
const near = (a: LngLat, b: LngLat) =>
  Math.abs(a[0] - b[0]) < TOL && Math.abs(a[1] - b[1]) < TOL;

/**
 * The search circle on screen: fully inside the visible map (above a phone's
 * bottom sheet) and framed — not left zoomed far out. Returns the numbers for
 * the failure message.
 */
async function circleOnScreen(page: Page) {
  const geo = await page.evaluate(async () => {
    const map = (window as any).__gctp.map;
    const c = (await map.getSource("gctp-search-center").getData()).features[0]
      .geometry.coordinates;
    const e = (await map.getSource("gctp-radius-handle").getData()).features[0]
      .geometry.coordinates;
    const pc = map.project(c);
    const pe = map.project(e);
    return { x: pc.x, y: pc.y, r: Math.hypot(pe.x - pc.x, pe.y - pc.y) };
  });
  const canvas = (await page.locator(".maplibregl-canvas").boundingBox())!;
  const sheet = await page.locator(".command-panel").boundingBox();
  // A phone's sheet covers the bottom of the map; a desktop dock sits beside it.
  const covers = sheet && sheet.width >= canvas.width * 0.9;
  const bottom = covers ? sheet!.y - canvas.y : canvas.height;
  const limit = Math.min(
    canvas.width / 2 - 40,
    geo.y - 60,
    bottom - geo.y - 20,
  );
  return { ...geo, bottom, width: canvas.width, limit };
}

async function roundTrip(
  page: Page,
  opts: { expandSheet?: boolean } = {},
): Promise<void> {
  // Every step redraws the map, at up to a second per frame on a busy machine:
  // measured there, steady progress but 34 to 41 s in all.
  test.setTimeout(60_000);
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await importFiles(page, FIXTURE);
  await cameraSettled(page);
  const before = await storedCenter(page);
  expect(near((await centres(page)).dot, before)).toBe(true);

  // To "Pick a cluster", with clusters discovered so the camera frames them.
  await page.getByRole("button", { name: /Pick a cluster/ }).click();
  const sidebar = page.locator(".command-panel__body");
  await sidebar.getByRole("button", { name: /Edit profile/ }).click();
  const panel = page.getByRole("dialog");
  await panel.getByRole("button", { name: "Advanced settings" }).click();
  await panel
    .getByRole("slider", { name: /Min caches per cluster/ })
    .press("Home");
  await panel.getByRole("button", { name: "Use without saving" }).click();
  await sidebar.getByRole("button", { name: "Discover clusters" }).click();
  await expect(page.locator(".cluster-card").first()).toBeVisible({
    timeout: 30_000,
  });
  await cameraSettled(page);
  if (opts.expandSheet) {
    // The owner reads the cluster list with the sheet pulled up.
    await page.getByRole("button", { name: "Expand panel" }).click();
    await page.waitForTimeout(400);
  }

  // Move the map away: Discover may leave it on the search centre, and then a
  // step switch that doesn't re-centre would go unnoticed. A `jumpTo` has no
  // user event, so the app doesn't take it as a new search centre.
  await page.evaluate(([lng, lat]) => {
    (window as any).__gctp.map.jumpTo({ center: [lng + 0.03, lat + 0.02] });
  }, before);
  expect(near((await centres(page)).map, before), "map moved away").toBe(false);

  // …and back to "Find caches".
  await page.getByRole("button", { name: /Find caches/ }).click();
  await cameraSettled(page);

  const after = await centres(page);
  expect(await storedCenter(page), "search centre unchanged").toEqual(before);
  expect(near(after.dot, before), `dot ${after.dot} vs ${before}`).toBe(true);
  expect(near(after.map, before), `map ${after.map} vs ${before}`).toBe(true);

  // The whole circle is in frame — and framed, not zoomed far out.
  const o = await circleOnScreen(page);
  const msg = JSON.stringify(o);
  expect(o.x - o.r, `left edge ${msg}`).toBeGreaterThanOrEqual(-2);
  expect(o.x + o.r, `right edge ${msg}`).toBeLessThanOrEqual(o.width + 2);
  expect(o.y - o.r, `top edge ${msg}`).toBeGreaterThanOrEqual(-2);
  expect(o.y + o.r, `bottom edge ${msg}`).toBeLessThanOrEqual(o.bottom + 2);
  expect(o.r, `framed, not zoomed out ${msg}`).toBeGreaterThanOrEqual(
    0.75 * o.limit,
  );

  // The next pan starts from the search centre: a tiny pan moves it a little,
  // never by the framing offset.
  const box = (await page.locator(".maplibregl-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 4, box.y + box.height / 2, {
    steps: 4,
  });
  await page.mouse.up();
  await cameraSettled(page);
  await page.waitForTimeout(800); // debounced commit
  const moved = await storedCenter(page);
  expect(Math.abs(moved[1] - before[1]), "latitude").toBeLessThan(TOL);
}

test("back from Pick a cluster to Find caches keeps the map on the search centre", async ({
  page,
}) => {
  await roundTrip(page);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });
  test("back from Pick a cluster to Find caches keeps the map on the search centre", async ({
    page,
  }) => {
    await roundTrip(page);
  });
  test("…also after reading the cluster list with the sheet pulled up", async ({
    page,
  }) => {
    await roundTrip(page, { expandSheet: true });
  });
});
