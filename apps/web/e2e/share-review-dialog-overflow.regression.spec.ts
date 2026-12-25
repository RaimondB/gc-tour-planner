// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test } from "@playwright/test";
import { storeBeforeOpening } from "./stored-settings.js";

/**
 * Regression: picking many files on the "back from geocaching.com" card made
 * the review dialog taller than the phone screen, with no way to scroll to the
 * Import button. The dialog must fit the viewport and scroll its file list.
 */
test.use({ viewport: { width: 390, height: 700 } });

test("the share review dialog fits a phone screen and scrolls a long file list", async ({
  page,
}) => {
  // Arm the card as if the Pocket Queries link was tapped a minute ago.
  await storeBeforeOpening(page, { "pq.openedAt": Date.now() - 60_000 });
  await page.goto("/");
  await expect(page.getByText(/Back from geocaching\.com/)).toBeVisible();

  const gpx = (i: number) =>
    `<gpx xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1"><wpt lat="52" lon="5"><name>GCOVF${i}</name><groundspeak:cache id="${i}"/></wpt></gpx>`;
  await page.getByTestId("pq-return-input").setInputFiles(
    Array.from({ length: 14 }, (_, i) => ({
      name: `pocket-query-${i + 1}.gpx`,
      mimeType: "application/gpx+xml",
      buffer: Buffer.from(gpx(i)),
    })),
  );

  const dialog = page.getByRole("dialog", { name: "Import shared files" });
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(700);

  // The actions stay reachable without scrolling the page…
  const importButton = dialog.getByRole("button", { name: "Import" });
  await expect(importButton).toBeInViewport();
  // …and the last file can be scrolled into view inside the dialog.
  const last = dialog.getByText("pocket-query-14.gpx");
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(importButton).toBeInViewport();

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});
