// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { createReadStream } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { expect } from "./account.js";
import { csrfHeader } from "./saved-tours.js";

type Files = Parameters<Locator["setInputFiles"]>[0];

/** Open the "Your caches" panel (ADR-0049) from the header, desktop or phone. */
export async function openYourCaches(page: Page): Promise<Locator> {
  await page
    .getByRole("button", { name: /^Your caches/ })
    .filter({ visible: true })
    .first()
    .click();
  const panel = page.getByRole("dialog", { name: "Your caches" });
  await expect(panel).toBeVisible();
  return panel;
}

/**
 * Import files through the "Your caches" panel, wait until the import is done,
 * and close the panel again.
 */
export async function importFiles(page: Page, files: Files): Promise<void> {
  const panel = await openYourCaches(page);
  await panel.locator('input[type="file"]').setInputFiles(files);
  await expect(panel.locator(".dropzone__success")).toBeVisible({
    timeout: 15_000,
  });
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toBeHidden();
}

/**
 * Import a file through the API, before the page opens. For a test that only
 * needs the caches: the panel takes seconds of its time limit on a busy machine.
 */
export async function importBeforeOpening(
  page: Page,
  path: string,
): Promise<void> {
  const res = await page.request.post("/api/gpx/upload", {
    multipart: { file: createReadStream(path) },
    headers: await csrfHeader(page),
  });
  expect(res.ok(), await res.text()).toBe(true);
}
