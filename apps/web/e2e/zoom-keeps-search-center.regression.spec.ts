// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";

/**
 * Regression (reported on UAT, 2026-12-12): in the "Find caches" step,
 * zooming in or out moved the search centre and its circle. The circle is a
 * reticle pinned to the viewport centre, and MapLibre's scroll / pinch /
 * double-click zoom zooms around the POINTER, so every zoom shifted the
 * map's centre — and with it the search area. Zooming must leave it where it
 * is; only panning repositions it.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

type LngLat = [number, number];

async function mapReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const map = (window as any).__gctp?.map;
      return Boolean(
        map?.isStyleLoaded() && map.getLayer("gctp-search-center-dot"),
      );
    },
    null,
    { timeout: 20_000 },
  );
  // Let the initial camera settle (load + framing) before measuring: the
  // reticle only follows the centre once the camera moves.
  // Polled with `page.evaluate`: `waitForFunction` takes an async predicate's
  // Promise as truthy and would resolve on the first evaluation.
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const map = (window as any).__gctp.map;
          if (map.isMoving() || !map.loaded()) return false;
          await new Promise((r) => setTimeout(r, 400));
          if (map.isMoving()) return false;
          const data = await map.getSource("gctp-search-center").getData();
          const [lng, lat] = data.features[0].geometry.coordinates;
          const c = map.getCenter();
          return Math.abs(lng - c.lng) < 1e-4 && Math.abs(lat - c.lat) < 1e-4;
        }),
      { timeout: 20_000, intervals: [250] },
    )
    .toBe(true);
}

/** Where the search-centre dot is, and the map's centre. */
async function centres(
  page: Page,
): Promise<{ dot: LngLat; map: LngLat; zoom: number }> {
  return page.evaluate(async () => {
    const map = (window as any).__gctp.map;
    const data = await map.getSource("gctp-search-center").getData();
    const c = map.getCenter();
    return {
      dot: data.features[0].geometry.coordinates,
      map: [c.lng, c.lat],
      zoom: map.getZoom(),
    };
  });
}

/** Wheel-zoom with the pointer well away from the map's centre, then let it settle. */
async function wheelZoomOffCentre(page: Page, deltaY: number): Promise<void> {
  const box = (await page.locator(".maplibregl-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.2);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const map = (window as any).__gctp.map;
        (window as any).__settled = new Promise<void>((r) =>
          map.once("moveend", () => r()),
        );
        resolve();
      }),
  );
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, deltaY);
  await page.evaluate(() => (window as any).__settled);
  await page.waitForTimeout(300);
  // A burst of wheel events can run more than one zoom animation: wait until
  // the camera has really stopped.
  await page.waitForFunction(
    () => !(window as any).__gctp.map.isMoving(),
    null,
    { timeout: 5_000 },
  ); // the debounced commit downstream of moveend
}

/** Off-centre point on the map canvas (page coordinates). */
async function offCentre(page: Page): Promise<{ x: number; y: number }> {
  const box = (await page.locator(".maplibregl-canvas").boundingBox())!;
  return { x: box.x + box.width * 0.8, y: box.y + box.height * 0.25 };
}

/** Run a gesture and wait until the camera has settled. */
async function settled(
  page: Page,
  gesture: () => Promise<void>,
): Promise<void> {
  await page.evaluate(() => {
    const map = (window as any).__gctp.map;
    (window as any).__settled = new Promise<void>((r) =>
      map.once("moveend", () => r()),
    );
  });
  await gesture();
  await page.evaluate(() => (window as any).__settled);
  await page.waitForTimeout(300);
  // A burst of wheel events can run more than one zoom animation: wait until
  // the camera has really stopped.
  await page.waitForFunction(
    () => !(window as any).__gctp.map.isMoving(),
    null,
    { timeout: 5_000 },
  );
}

/**
 * Same place within ~10 m. MapLibre rounds its centre by a few metres (the dot
 * may be drawn from the stored centre or from the map's), while the bug moved
 * the search area by kilometres.
 */
const TOL = 1e-4;
const near = (a: LngLat, b: LngLat) =>
  Math.abs(a[0] - b[0]) < TOL && Math.abs(a[1] - b[1]) < TOL;

test("zooming in the Find step keeps the search centre and circle where they are", async ({
  page,
}) => {
  await page.goto("/");
  await mapReady(page);
  const before = await centres(page);
  expect(
    near(before.dot, before.map),
    `the reticle starts at the map centre ${JSON.stringify(before)}`,
  ).toBe(true);

  await wheelZoomOffCentre(page, -240); // zoom in
  const zoomedIn = await centres(page);
  expect(zoomedIn.zoom).toBeGreaterThan(before.zoom);
  expect(
    near(zoomedIn.dot, before.dot),
    `search centre after zooming in ${JSON.stringify({ before: before.dot, after: zoomedIn.dot })}`,
  ).toBe(true);
  expect(near(zoomedIn.map, before.map), "map centre after zooming in").toBe(
    true,
  );

  await wheelZoomOffCentre(page, 240); // zoom out
  const zoomedOut = await centres(page);
  expect(zoomedOut.zoom).toBeLessThan(zoomedIn.zoom);
  expect(
    near(zoomedOut.dot, before.dot),
    "search centre after zooming out",
  ).toBe(true);
  expect(near(zoomedOut.map, before.map), "map centre after zooming out").toBe(
    true,
  );
});

test("double-click zoom (and Shift + double-click) in the Find step keeps the search centre", async ({
  page,
}) => {
  await page.goto("/");
  await mapReady(page);
  const before = await centres(page);
  const p = await offCentre(page);

  await settled(page, () => page.mouse.dblclick(p.x, p.y));
  const zoomedIn = await centres(page);
  expect(zoomedIn.zoom).toBeCloseTo(before.zoom + 1, 1);
  expect(
    near(zoomedIn.dot, before.dot),
    "search centre after double-click",
  ).toBe(true);

  await page.keyboard.down("Shift");
  await settled(page, () => page.mouse.dblclick(p.x, p.y));
  await page.keyboard.up("Shift");
  const zoomedOut = await centres(page);
  expect(zoomedOut.zoom).toBeCloseTo(before.zoom, 1);
  expect(
    near(zoomedOut.dot, before.dot),
    "search centre after Shift + double-click",
  ).toBe(true);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("double-tap zoom in the Find step keeps the search centre", async ({
    page,
  }) => {
    await page.goto("/");
    await mapReady(page);
    const before = await centres(page);
    const p = await offCentre(page);

    await settled(page, async () => {
      await page.touchscreen.tap(p.x, p.y);
      await page.waitForTimeout(80);
      await page.touchscreen.tap(p.x, p.y);
    });
    const after = await centres(page);
    expect(after.zoom).toBeCloseTo(before.zoom + 1, 1);
    expect(near(after.dot, before.dot), "search centre after double-tap").toBe(
      true,
    );
  });
});
