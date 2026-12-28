// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from "@playwright/test";
import { expect } from "./account.js";

/**
 * Offline in the browser tests: no API call of the page or its other tabs gets
 * through. The page itself still loads, because the service worker is off in a
 * dev build (ADR-0029). Requests outside the page still work.
 */
const API = "**/api/**";

/** The app checks its connection now instead of within 20 s. */
function probe(page: Page): Promise<void> {
  return page.evaluate(() => void window.dispatchEvent(new Event("online")));
}

/** The app knows whether it is online. */
export async function knowsConnection(
  page: Page,
  online: boolean,
): Promise<void> {
  const banner = page.locator(".offline-banner");
  await expect(async () => {
    // StrictMode drops the first probe in a dev build; ask until one counts.
    await probe(page);
    await expect(banner).toHaveCount(online ? 0 : 1, { timeout: 500 });
  }).toPass({ timeout: 15_000 });
}

export async function goOffline(page: Page): Promise<void> {
  await page.context().route(API, (r) => r.abort());
  await knowsConnection(page, false);
}

export async function goOnline(page: Page): Promise<void> {
  await page.context().unroute(API);
  await knowsConnection(page, true);
}
