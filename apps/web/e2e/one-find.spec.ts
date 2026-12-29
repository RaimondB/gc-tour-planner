// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { writeFileSync } from "node:fs";
import type { Locator, Page, Request, TestInfo } from "@playwright/test";
import { expect, test } from "./account.js";
import { importBeforeOpening } from "./import-files.js";
import {
  closeCacheWindow,
  foundOnMap,
  look,
  openCacheWindow,
} from "./map-markers.js";
import { apiOutsidePage } from "./saved-tours.js";
import { storeBeforeOpening } from "./stored-settings.js";

/**
 * One find changes one cache: once the server has it, the app changes that
 * cache in the lists it has loaded, and loads no list, tour or route again for
 * it. Which reads are loaded all the same is in `refresh.test.ts`.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const MIDDLE: [number, number] = [5.202, 52.151];
const AT: Record<string, [number, number]> = {
  GCONE01: [5.2, 52.15],
  GCONE02: [5.204, 52.15],
  GCONE03: [5.204, 52.152],
  GCONE04: [5.2, 52.152],
};
const CODES = Object.keys(AT);

const gpx = () => `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP one find</name>
  <time>${new Date().toISOString()}</time>${CODES.map(
    (code, i) => `
  <wpt lat="${AT[code]![1]}" lon="${AT[code]![0]}">
    <name>${code}</name>
    <groundspeak:cache id="${960 + i}" available="True" archived="False">
      <groundspeak:name>One find ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
      <groundspeak:difficulty>1.5</groundspeak:difficulty>
      <groundspeak:terrain>2</groundspeak:terrain>
    </groundspeak:cache>
  </wpt>`,
  ).join("")}
</gpx>`;

/**
 * What a page asked the API and hasn't got yet. Not `networkidle`: that also
 * waits for map tiles, which can take half a minute.
 */
const onTheirWay = new WeakMap<Page, Set<Request>>();

/** The caches, on the map; returns what the page asks from the API. */
async function openMap(
  page: Page,
  info: TestInfo,
  hideFound: boolean,
  more: Record<string, unknown> = {},
): Promise<string[]> {
  const file = info.outputPath("one-find.gpx");
  writeFileSync(file, gpx());
  await importBeforeOpening(page, file);
  await storeBeforeOpening(page, {
    "planner-settings": {
      version: 2,
      center: MIDDLE,
      profile: {
        filters: { excludeFound: hideFound },
        advanced: { minClusterSize: 2 },
      },
    },
    ...more,
  });
  await page.addInitScript(() =>
    localStorage.setItem("gctp:ui:sheet-snap", JSON.stringify("peek")),
  );
  const asked: string[] = [];
  const open = new Set<Request>();
  onTheirWay.set(page, open);
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (!pathname.startsWith("/api/")) return;
    open.add(r);
    asked.push(
      `${r.method()} ${pathname.slice(4).replace(/[\da-f-]{36}|\d+/g, "#")}`,
    );
  });
  page.on("requestfinished", (r) => open.delete(r));
  page.on("requestfailed", (r) => open.delete(r));
  await page.goto("/");
  await expect
    .poll(async () => Object.keys(await foundOnMap(page, "caches")).sort(), {
      timeout: 20_000,
    })
    .toEqual(CODES);
  return asked;
}

const onMap = (page: Page) => foundOnMap(page, "caches");

/** Lists of caches, tours and routes; not one cache or its find. */
const lists = (asked: string[]) =>
  asked.filter((a) => /^GET \/(caches(\/by-ids)?|tours\b.*)$/.test(a));

async function openWindowOf(page: Page, code: string): Promise<Locator> {
  await look(page, AT[code]!, 16);
  const popup = await openCacheWindow(page, code, AT[code]!);
  await expect(popup).toContainText("D 1.5 / T 2");
  // A list that is still on its way would rightly be loaded again.
  await expect.poll(() => onTheirWay.get(page)!.size).toBe(0);
  return popup;
}

/** Tap the button, wait until the server has it, and a little longer. */
async function tap(
  page: Page,
  popup: Locator,
  name: "Mark as found" | "Unmark as found",
): Promise<void> {
  const answer = page.waitForResponse((r) => r.url().endsWith("/finds"));
  await popup.getByRole("button", { name, exact: true }).click();
  expect((await answer).ok()).toBe(true);
  await page.waitForTimeout(1_000);
}

for (const [size, use] of [
  ["desktop", { viewport: { width: 1280, height: 800 } }],
  [
    "phone",
    { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true },
  ],
] as const)
  test.describe(size, () => {
    test.use(use);

    test("a found cache fades, and unmarking brings it back, without loading a list", async ({
      page,
    }, info) => {
      test.setTimeout(60_000);
      const asked = await openMap(page, info, false);
      const popup = await openWindowOf(page, "GCONE03");
      asked.length = 0;
      await tap(page, popup, "Mark as found");
      expect(await onMap(page)).toEqual({
        GCONE01: 0,
        GCONE02: 0,
        GCONE03: 1,
        GCONE04: 0,
      });
      await tap(page, popup, "Unmark as found");
      expect((await onMap(page)).GCONE03).toBe(0);
      expect(asked).toContain("POST /caches/#/finds");
      expect(asked).toContain("DELETE /caches/#/finds");
      expect(lists(asked)).toEqual([]);

      // The server agrees.
      await tap(page, popup, "Mark as found");
      await page.reload();
      await expect.poll(() => onMap(page)).toMatchObject({ GCONE03: 1 });
      expect(Object.keys(await onMap(page))).toHaveLength(CODES.length);
    });
  });

test("Hide found is on: the cache leaves the map without loading a list, and unmarking brings it back", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  const asked = await openMap(page, info, true);
  const popup = await openWindowOf(page, "GCONE03");
  asked.length = 0;
  await tap(page, popup, "Mark as found");
  expect(await onMap(page)).toEqual({ GCONE01: 0, GCONE02: 0, GCONE04: 0 });
  expect(lists(asked)).toEqual([]);
  // Only the server knows whether it belongs in the list again.
  await tap(page, popup, "Unmark as found");
  await expect.poll(() => onMap(page)).toMatchObject({ GCONE03: 0 });
  expect(lists(asked)).toEqual(["GET /caches"]);
});

test("Hide found is on and the cache is in an unsaved plan: it stays, faded, and only it is loaded", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  const asked = await openMap(page, info, true, {
    "ui:active-step": '"clusters"',
  });
  const panel = page.locator(".command-panel");
  await panel
    .getByRole("button", { name: "Discover clusters" })
    .first()
    .click({ timeout: 15_000 });
  await expect(page.getByRole("option")).toHaveCount(1, { timeout: 30_000 });
  await panel
    .getByRole("button", { name: /^Plan cluster #1/ })
    .first()
    .click();
  const stops = async () => Object.keys(await foundOnMap(page, "stops")).sort();
  await expect
    .poll(async () => (await stops()).length, { timeout: 30_000 })
    .toBeGreaterThan(1);
  await page.waitForFunction(() => !(window as any).__gctp.map.isMoving());
  // The planner chooses which caches become stops.
  const planned = await stops();
  const stop = planned[0]!;
  const popup = await openWindowOf(page, stop);
  asked.length = 0;
  await tap(page, popup, "Mark as found");
  await expect.poll(() => onMap(page)).toMatchObject({ [stop]: 1 });
  expect(await stops()).toEqual(planned);
  expect(lists(asked)).toEqual(["GET /caches/by-ids"]);
  await closeCacheWindow(popup);
});

test("a find while the map has lost its graphics context is drawn once that is back", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  await openMap(page, info, false);
  const popup = await openWindowOf(page, "GCONE03");
  await page.evaluate(() => {
    const w = window as any;
    const gl = w.__gctp.map.getCanvas().getContext("webgl2");
    w.__lost = gl.getExtension("WEBGL_lose_context");
    w.__lost.loseContext();
  });
  await expect
    .poll(() => page.evaluate(() => !(window as any).__gctp.map.style))
    .toBe(true);
  await popup.getByRole("button", { name: "Mark as found" }).click();
  await expect(
    popup.getByRole("button", { name: "Unmark as found" }),
  ).toBeVisible();
  await page.evaluate(() => (window as any).__lost.restoreContext());
  await expect
    .poll(() => onMap(page), { timeout: 15_000 })
    .toEqual({ GCONE01: 0, GCONE02: 0, GCONE03: 1, GCONE04: 0 });
});

test("only a find in a saved tour loads the tours again", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  const asked = await openMap(page, info, false);
  const { caches } = await apiOutsidePage<{
    caches: { id: number; code: string }[];
  }>(page, `/caches?lng=${MIDDLE[0]}&lat=${MIDDLE[1]}&radiusM=1000`);
  const plan = await apiOutsidePage(page, "/tours/plan", "POST", {
    cacheIds: caches.filter((c) => c.code !== "GCONE03").map((c) => c.id),
    timePerCacheMinutes: 3,
  });
  await apiOutsidePage(page, "/tours", "POST", { name: "One find", plan });
  await page.reload();
  await expect.poll(() => onMap(page)).toMatchObject({ GCONE03: 0 });

  let popup = await openWindowOf(page, "GCONE03");
  asked.length = 0;
  await tap(page, popup, "Mark as found");
  expect((await onMap(page)).GCONE03).toBe(1);
  expect(lists(asked)).toEqual([]);
  await closeCacheWindow(popup);

  popup = await openWindowOf(page, "GCONE02");
  asked.length = 0;
  await tap(page, popup, "Mark as found");
  expect((await onMap(page)).GCONE02).toBe(1);
  expect(lists(asked)).toEqual(["GET /tours/footprints"]);
});
