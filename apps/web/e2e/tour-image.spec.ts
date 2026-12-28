// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { writeFileSync } from "node:fs";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "./account.js";
import { importBeforeOpening } from "./import-files.js";
import { look, openCacheWindow } from "./map-markers.js";
import { apiOutsidePage } from "./saved-tours.js";
import { storeBeforeOpening } from "./stored-settings.js";

/**
 * The small image in My Tours shows the route that is stored, or there is none
 * (FR-W4). That the server drops it with the route is in the integration test
 * of the saved tours.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const TOUR = "E2E tour image";
const MIDDLE: [number, number] = [5.402, 52.301];
const AT: Record<string, [number, number]> = {
  GCIMG01: [5.4, 52.3],
  GCIMG02: [5.404, 52.3],
  GCIMG03: [5.404, 52.302],
  GCIMG04: [5.4, 52.302],
  GCIMG05: [5.407, 52.301],
};
/** Not in the tour. */
const ELSEWHERE = "GCIMG05";
const CODES = Object.keys(AT).filter((code) => code !== ELSEWHERE);
const TILES = "https://tile.openstreetmap.org/**";
const FONTS = "https://demotiles.maplibre.org/font/**";
const TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const gpx = () => `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP tour image</name>
  <time>${new Date().toISOString()}</time>${Object.keys(AT)
    .map(
      (code, i) => `
  <wpt lat="${AT[code]![1]}" lon="${AT[code]![0]}">
    <name>${code}</name>
    <groundspeak:cache id="${980 + i}" available="True" archived="False">
      <groundspeak:name>Tour image ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
    )
    .join("")}
</gpx>`;

/** A saved tour along all caches; `background.answers` is the map's. */
async function prepare(page: Page, info: TestInfo) {
  const file = info.outputPath("tour-image.gpx");
  writeFileSync(file, gpx());
  await importBeforeOpening(page, file);
  const { caches } = await apiOutsidePage<{
    caches: { id: number; code: string }[];
  }>(page, `/caches?lng=${MIDDLE[0]}&lat=${MIDDLE[1]}&radiusM=1000`);
  const ids = new Map(caches.map((c) => [c.code, c.id]));
  const plan = await apiOutsidePage(page, "/tours/plan", "POST", {
    cacheIds: CODES.map((c) => ids.get(c)!),
    timePerCacheMinutes: 3,
  });
  const { id } = await apiOutsidePage<{ id: string }>(page, "/tours", "POST", {
    name: TOUR,
    plan,
  });
  const background = { answers: true };
  await page.route(TILES, async (r) => {
    if (background.answers)
      await r.fulfill({ contentType: "image/png", body: TILE });
  });
  await page.route(FONTS, (r) => r.abort());
  await storeBeforeOpening(page, {
    "planner-settings": { version: 2, center: MIDDLE },
  });
  return { id, ids, background };
}

const row = (page: Page) =>
  page.locator(".tours-list__item").filter({ hasText: TOUR });
const image = (page: Page) => row(page).locator("img.tours-list__thumb");

/** Inside the app: the page isn't loaded again. */
async function toMyTours(page: Page): Promise<void> {
  await page.getByRole("link", { name: "My tours" }).click();
  await expect(row(page)).toBeVisible();
}

const openIt = (page: Page) =>
  row(page).getByRole("button", { name: "Open" }).click();

const imageStored = (page: Page, id: string) =>
  page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      r.url().endsWith(`/tours/${id}/preview`),
    { timeout: 20_000 },
  );

const shownStats = (page: Page) => page.locator(".tour-peek__stats").first();

/** Replan the opened tour with only its first caches. */
async function replanWith(page: Page, count: number, ids: Map<string, number>) {
  await page.route(
    "**/api/tours/plan",
    async (r) => {
      const cacheIds = CODES.slice(0, count).map((c) => ids.get(c)!);
      const response = await r.fetch({
        postData: JSON.stringify({ cacheIds, timePerCacheMinutes: 3 }),
      });
      await r.fulfill({ response });
    },
    { times: 1 },
  );
  const before = await shownStats(page).innerText();
  await page.getByRole("button", { name: "Replan" }).first().click();
  await expect(shownStats(page)).not.toHaveText(before, { timeout: 20_000 });
}

/** Replan the opened tour without its last cache, and press Save changes. */
async function startSavingShorter(page: Page, ids: Map<string, number>) {
  await expect(shownStats(page)).toContainText(`${CODES.length} caches`, {
    timeout: 20_000,
  });
  await replanWith(page, CODES.length - 1, ids);
  await look(page, MIDDLE, 15.5);
  await page.getByRole("button", { name: /Save changes/ }).click();
}

async function saveShorter(page: Page, ids: Map<string, number>) {
  await startSavingShorter(page, ids);
  await expect(page.getByRole("button", { name: /Saved ✓/ })).toBeVisible({
    timeout: 20_000,
  });
}

/** The pixels on screen in My Tours, and those of what the server has now. */
async function expectStoredImage(page: Page, id: string): Promise<string> {
  await expect(image(page)).toBeVisible();
  const res = await page.request.get(`/api/tours/${id}/preview`, {
    headers: { "Cache-Control": "no-cache" },
  });
  expect(res.ok()).toBe(true);
  const stored = (await res.body()).toString("base64");
  const pixels = await image(page).evaluate(async (shown, stored) => {
    const server = new Image();
    server.src = `data:image/webp;base64,${stored}`;
    const read = async (img: HTMLImageElement) => {
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext("2d")!.drawImage(img, 0, 0);
      return canvas.toDataURL();
    };
    return {
      shown: await read(shown as HTMLImageElement),
      server: await read(server),
    };
  }, stored);
  expect(
    pixels.shown === pixels.server,
    "My Tours shows the image the server has",
  ).toBe(true);
  return stored;
}

test.use({
  viewport: { width: 1280, height: 800 },
  contextOptions: { reducedMotion: "reduce" },
});

test("saving a new route ends with its image in My Tours, not the one from before", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const { id, ids } = await prepare(page, info);
  await page.goto("/tours");
  await expect(row(page)).toBeVisible({ timeout: 15_000 });
  const first = imageStored(page, id);
  await openIt(page);
  expect((await first).ok()).toBe(true);
  await toMyTours(page);
  const before = await expectStoredImage(page, id);

  await openIt(page);
  await saveShorter(page, ids);
  await toMyTours(page);
  const after = await expectStoredImage(page, id);
  expect(after === before, "the new route has its own image").toBe(false);
  await page.reload();
  await expectStoredImage(page, id);
});

for (const [what, change] of [
  [
    "a replan",
    (page: Page, ids: Map<string, number>) =>
      replanWith(page, CODES.length, ids),
  ],
  [
    "another tour opened",
    async (page: Page) => {
      const popup = await openCacheWindow(page, ELSEWHERE, AT[ELSEWHERE]!);
      const before = await shownStats(page).innerText();
      await popup.getByRole("button", { name: "Open" }).click();
      await expect(shownStats(page)).not.toHaveText(before);
    },
  ],
] as const)
  test(`${what} during a slow save doesn't become the image of the saved tour`, async ({
    page,
  }, info) => {
    test.setTimeout(90_000);
    const { id, ids } = await prepare(page, info);
    await apiOutsidePage(page, "/tours", "POST", {
      name: "E2E other tour",
      plan: await apiOutsidePage(page, "/tours/plan", "POST", {
        cacheIds: [ELSEWHERE, CODES[1]!].map((c) => ids.get(c)!),
        timePerCacheMinutes: 3,
      }),
    });
    await page.goto("/tours");
    await expect(row(page)).toBeVisible({ timeout: 15_000 });
    const first = imageStored(page, id);
    await openIt(page);
    expect((await first).ok()).toBe(true);

    let answer = () => {};
    const changed = new Promise<void>((resolve) => (answer = resolve));
    await page.route(`**/api/tours/${id}`, async (r) => {
      if (r.request().method() !== "PUT") return r.fallback();
      const response = await r.fetch();
      await changed;
      await r.fulfill({ response });
    });
    let stored = 0;
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().endsWith(`/tours/${id}/preview`))
        stored += 1;
    });
    await startSavingShorter(page, ids);
    await change(page, ids);
    // Read again once the save is done with the image.
    const redrawn = page.waitForResponse("**/api/tours/footprints", {
      timeout: 20_000,
    });
    answer();
    await redrawn;
    expect(stored).toBe(0);
    await toMyTours(page);
    await expect(image(page)).toHaveCount(0);

    const next = imageStored(page, id);
    await openIt(page);
    expect((await next).ok()).toBe(true);
    await toMyTours(page);
    await expectStoredImage(page, id);
  });

test("saved while the background hangs: no old image, and the next opening makes one", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const { id, ids, background } = await prepare(page, info);
  await page.goto("/tours");
  await expect(row(page)).toBeVisible({ timeout: 15_000 });
  const first = imageStored(page, id);
  await openIt(page);
  expect((await first).ok()).toBe(true);
  await toMyTours(page);
  await expectStoredImage(page, id);

  await openIt(page);
  background.answers = false;
  await saveShorter(page, ids);
  await toMyTours(page);
  await expect(image(page)).toHaveCount(0);
  await page.reload();
  await expect(row(page)).toBeVisible({ timeout: 15_000 });
  await expect(image(page)).toHaveCount(0);

  background.answers = true;
  const next = imageStored(page, id);
  await openIt(page);
  expect((await next).ok()).toBe(true);
  await toMyTours(page);
  await expectStoredImage(page, id);
});
