// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { openYourCaches } from "./import-files.js";
import { strToU8, zipSync } from "fflate";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CACHES = readFileSync(
  join(__dirname, "fixtures", "smoke-pq.gpx"),
  "utf8",
);

/**
 * FR-I21 — a Pocket Query arrives as a zip holding `<id>.gpx` (caches) and
 * `<id>-wpts.gpx` (additional waypoints). The browser unzips it, uploads the
 * caches file first and the waypoints file second, and reports per file. The
 * waypoints only attach if their parent caches exist, so "1 waypoint" proves
 * the order end-to-end. Both files get a run-unique comment so the FR-I12
 * duplicate skip never short-circuits a re-run against a warm dev DB.
 */
test("a Pocket Query zip uploads caches before waypoints, one row per file", async ({
  page,
}) => {
  const stamp = `<!-- e2e ${Date.now()} -->`;
  const wpts = `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0" version="1.0" creator="gctp e2e">
${stamp}
<wpt lat="52.0912" lon="5.1215"><name>PKSMK01</name><desc>Parking</desc><sym>Parking Area</sym></wpt>
</gpx>`;
  const zip = zipSync({
    // Waypoints first in the archive: the client must still upload it last.
    "9999-wpts.gpx": strToU8(wpts),
    "9999.gpx": strToU8(CACHES.replace("<gpx", `${stamp}\n<gpx`)),
  });

  await page.goto("/");
  const panel = await openYourCaches(page);
  await panel.locator('input[type="file"]').setInputFiles([
    { name: "9999.zip", mimeType: "application/zip", buffer: Buffer.from(zip) },
    {
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not a gpx"),
    },
  ]);

  const rows = page.locator(".import-results > li");
  await expect(rows).toHaveCount(3, { timeout: 15_000 });
  await expect(rows.nth(0)).toContainText("9999.gpx");
  await expect(rows.nth(0)).toContainText("3 caches", { timeout: 15_000 });
  await expect(rows.nth(1)).toContainText("9999-wpts.gpx");
  await expect(rows.nth(1)).toContainText("1 waypoint", { timeout: 15_000 });
  await expect(rows.nth(2)).toContainText("Not a GPX file");
});
