// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { BrowserContext, Page } from "@playwright/test";
import { expect } from "./account.js";

/**
 * Offline in the browser tests: no API call of the page or its other tabs gets
 * through. The page itself still loads, because the service worker is off in a
 * dev build (ADR-0029). Requests outside the page still work.
 */
const API = "**/api/**";

/**
 * The app knows whether it is online. Offline takes three failed checks, 5 s
 * apart; the page's clock jumps over those waits. That it takes about 10 s on a
 * real clock is in `short-drop.spec.ts`.
 */
export async function knowsConnection(
  page: Page,
  online: boolean,
): Promise<void> {
  // Every page for signed-in users has it; the banner is only on the planner.
  const badge = page.locator(".offline-badge");
  // It starts checking now instead of within 20 s. Once: each time the count
  // starts again.
  await page.evaluate(() => void window.dispatchEvent(new Event("online")));
  if (online) {
    await expect(badge).toHaveCount(0, { timeout: 20_000 });
    return;
  }
  await expect
    .poll(
      async () => {
        await page.clock.fastForward(5_000);
        return badge.count();
      },
      { timeout: 20_000 },
    )
    .toBe(1);
}

/** Installing the clock again would put the page's date back. */
const canJump = new WeakSet<BrowserContext>();

/**
 * From here on the page and its other tabs have a clock that can jump. What the
 * page was already waiting for stays on the real clock, so the app's next check
 * of every 20 s can still come once by itself. `performance.now()` can go back
 * here: after removing an offline map, taps in My Tours may do nothing for long.
 */
export async function goOffline(page: Page): Promise<void> {
  const context = page.context();
  // First: a jump also cuts off a check that still waits for its answer, which
  // then counts as failed.
  await context.route(API, (r) => r.abort());
  if (!canJump.has(context)) await page.clock.install();
  canJump.add(context);
  await knowsConnection(page, false);
}

export async function goOnline(page: Page): Promise<void> {
  await page.context().unroute(API);
  await knowsConnection(page, true);
}
