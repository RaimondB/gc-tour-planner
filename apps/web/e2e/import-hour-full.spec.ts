// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { GPX_MAX_ZIP_MEMBERS, IMPORT_FILES_PER_HOUR } from "@gctp/shared/gpx";
import type { Page } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { expect, test } from "./account.js";
import { openYourCaches } from "./import-files.js";
import { csrfHeader } from "./saved-tours.js";
import { auditScreen } from "./ux-audit.js";

/** One waypoint without a cache: an import that costs the server next to nothing. */
const waypointFile = (code: string) =>
  `<gpx xmlns="http://www.topografix.com/GPX/1/0" version="1.0" creator="gctp e2e"><wpt lat="52.09" lon="5.12"><name>${code}</name><sym>Parking Area</sym></wpt></gpx>`;

/**
 * Import files through the API, in a few zips instead of 100 uploads. A full
 * zip is always finished, so the last one may begin with less room.
 */
async function importNumbered(
  page: Page,
  from: number,
  to: number,
): Promise<void> {
  const headers = await csrfHeader(page);
  for (let first = from; first < to; first += GPX_MAX_ZIP_MEMBERS) {
    const names = Array.from(
      { length: GPX_MAX_ZIP_MEMBERS },
      (_, i) => `PK${first + i}`,
    );
    const zip = zipSync(
      Object.fromEntries(
        names.map((n) => [`${n}.gpx`, strToU8(waypointFile(n))]),
      ),
    );
    const res = await page.request.post("/api/gpx/upload-zip", {
      multipart: {
        file: {
          name: `${first}.zip`,
          mimeType: "application/zip",
          buffer: Buffer.from(zip),
        },
      },
      headers,
    });
    expect(res.ok(), await res.text()).toBe(true);
  }
}

/**
 * The app, without what makes the software-drawn map slow: every click waits
 * for the map on a busy machine, and here it only sits behind the panel.
 */
async function openApp(page: Page): Promise<void> {
  await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
  await page.goto("/");
}

test.use({ contextOptions: { reducedMotion: "reduce" } });

// FR-I25: the real refusal of a full hour.

test("the hour gets full with the panel open: the message shows and the keyboard stays", async ({
  page,
}) => {
  const lastZip = IMPORT_FILES_PER_HOUR - GPX_MAX_ZIP_MEMBERS;
  await importNumbered(page, 0, lastZip);
  await openApp(page);

  // Two files imported before, and then the hour gets full.
  const yourCaches = await openYourCaches(page);
  await yourCaches.locator('input[type="file"]').setInputFiles(
    ["PK0", "PK1"].map((name) => ({
      name: `${name}.gpx`,
      mimeType: "application/gpx+xml",
      buffer: Buffer.from(waypointFile(name)),
    })),
  );
  const anyway = yourCaches.getByRole("button", { name: "Upload anyway" });
  await expect(anyway).toHaveCount(2, { timeout: 15_000 });
  await importNumbered(page, lastZip, IMPORT_FILES_PER_HOUR);
  await anyway.nth(1).press("Enter");
  await expect(
    yourCaches.getByText(/^You can import 100 files an hour\./),
  ).toBeInViewport({ timeout: 15_000 });
  // The keyboard stays where it was.
  await expect(anyway).toHaveCount(2);
  await expect(anyway.nth(1)).toBeFocused();
  await yourCaches.getByRole("button", { name: "Close" }).click();
  await expect(yourCaches).toBeHidden();

  // Opened again with other files, it shows only those.
  await openYourCaches(page);
  await yourCaches.locator('input[type="file"]').setInputFiles({
    name: "another.gpx",
    mimeType: "application/gpx+xml",
    buffer: Buffer.from(waypointFile("another")),
  });
  await expect(yourCaches.locator(".import-results > li")).toHaveText(
    [/another\.gpx.*Not imported yet/s],
    { timeout: 15_000 },
  );
});

for (const [device, viewport] of [
  ["a desktop", { width: 1280, height: 800 }],
  ["a phone", { width: 390, height: 780 }],
] as const) {
  test.describe(`on ${device}`, () => {
    test.use({ viewport });

    test("a full hour: says when to go on, and which files aren't in yet", async ({
      page,
    }) => {
      await importNumbered(page, 0, IMPORT_FILES_PER_HOUR);
      await openApp(page);
      const panel = await openYourCaches(page);
      await panel.locator('input[type="file"]').setInputFiles(
        ["first", "second"].map((name) => ({
          name: `${name}-pocket-query-with-a-long-name-and-no-spaces.gpx`,
          mimeType: "application/gpx+xml",
          buffer: Buffer.from(waypointFile(name)),
        })),
      );

      const message = panel.getByText(
        /^You can import 100 files an hour\. Go on after \d{1,2}:\d{2}( [AP]M)? with the same files: the ones already imported are skipped\.$/,
      );
      await expect(message).toBeInViewport({ timeout: 15_000 });
      const rows = panel.locator(".import-results > li");
      await expect(rows).toHaveCount(2);
      for (const row of await rows.all())
        await expect(row).toContainText("Not imported yet");
      await expect(panel).not.toContainText("Upload failed");

      // Everything wraps inside its box.
      for (const box of [message, ...(await rows.all())])
        expect(
          await box.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(0);

      await auditScreen(page, "import-hour-full");

      await panel.getByRole("button", { name: "Close" }).click();
      await expect(panel).toBeHidden();
    });
  });
}
