// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { look, openCacheWindow } from "./map-markers.js";
import { csrfHeader } from "./saved-tours.js";
import { storeBeforeOpening } from "./stored-settings.js";

/**
 * "Remove solved coordinates" in the cache window: the cache goes back to its
 * posted place on the map, without a reload.
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const CODE = "GCSOLV1";
const POSTED: [number, number] = [5.302, 52.201];
const SOLVED: [number, number] = [5.306, 52.203];

const gpx = ([lng, lat]: [number, number]) =>
  `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP solved mystery</name>
  <time>${new Date().toISOString()}</time>
  <wpt lat="${lat}" lon="${lng}">
    <name>${CODE}</name>
    <groundspeak:cache id="951" available="True" archived="False">
      <groundspeak:name>Solved mystery</groundspeak:name>
      <groundspeak:type>Unknown Cache</groundspeak:type>
      <groundspeak:difficulty>3</groundspeak:difficulty>
      <groundspeak:terrain>1.5</groundspeak:terrain>
    </groundspeak:cache>
  </wpt>
</gpx>`;

async function upload(
  page: Page,
  at: [number, number],
  solved: boolean,
): Promise<void> {
  const res = await page.request.post("/api/gpx/upload", {
    multipart: {
      file: {
        name: "mystery.gpx",
        mimeType: "application/gpx+xml",
        buffer: Buffer.from(gpx(at)),
      },
      solvedCoordinates: String(solved),
    },
    headers: await csrfHeader(page),
  });
  expect(res.ok(), await res.text()).toBe(true);
}

/** Where the map has the cache, to about a metre. */
const place = (page: Page) =>
  page.evaluate(async (code) => {
    const src = (window as any).__gctp?.map?.getSource("gctp-caches");
    const cache = (await src?.getData())?.features.find(
      (f: any) => f.properties.code === code,
    );
    return cache?.geometry.coordinates.map((n: number) => +n.toFixed(5));
  }, CODE);

test("the cache goes back to its posted place on the map", async ({ page }) => {
  await upload(page, POSTED, false);
  await upload(page, SOLVED, true);
  await storeBeforeOpening(page, {
    "planner-settings": { version: 2, center: POSTED },
  });
  await page.goto("/");
  await expect.poll(() => place(page), { timeout: 20_000 }).toEqual(SOLVED);

  await look(page, SOLVED, 16);
  const popup = await openCacheWindow(page, CODE, SOLVED);
  await popup
    .getByRole("button", { name: "Remove solved coordinates" })
    .click();

  await expect.poll(() => place(page)).toEqual(POSTED);
  await expect(popup).not.toContainText("Plotted at your solved coordinate.");
});
