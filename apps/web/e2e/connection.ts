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

/**
 * The app knows whether it is online. Offline takes three failed checks, so
 * about 10 seconds.
 */
export async function knowsConnection(
  page: Page,
  online: boolean,
): Promise<void> {
  // It starts checking now instead of within 20 s. Once: each time the count
  // starts again.
  await page.evaluate(() => void window.dispatchEvent(new Event("online")));
  await expect(page.locator(".offline-banner")).toHaveCount(online ? 0 : 1, {
    timeout: 20_000,
  });
}

export async function goOffline(page: Page): Promise<void> {
  await page.context().route(API, (r) => r.abort());
  await knowsConnection(page, false);
}

export async function goOnline(page: Page): Promise<void> {
  await page.context().unroute(API);
  await knowsConnection(page, true);
}
