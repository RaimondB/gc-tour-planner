// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from "@playwright/test";
import { apiOutsidePage } from "./saved-tours.js";

/**
 * What the planner stored in this browser, under the id of its account
 * (`src/lib/account-storage.ts`). Panel height and hints belong to the device:
 * use their plain `gctp:` keys.
 */
type Items = Record<string, unknown>;

/** Values as the page stores them; null removes the item. */
async function keyed(
  page: Page,
  items: Items,
): Promise<[string, string | null][]> {
  const { id } = await apiOutsidePage<{ id: string }>(page, "/auth/me");
  return Object.entries(items).map(([name, value]) => [
    `gctp:account:${id}:${name}`,
    value === null || typeof value === "string" ? value : JSON.stringify(value),
  ]);
}

function write(items: [string, string | null][]): void {
  for (const [key, value] of items)
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
}

/** In the open page. A string is stored as it is, anything else as JSON. */
export async function store(page: Page, items: Items): Promise<void> {
  await page.evaluate(write, await keyed(page, items));
}

/** At every page load, before the app starts. */
export async function storeBeforeOpening(
  page: Page,
  items: Items,
): Promise<void> {
  await page.addInitScript(write, await keyed(page, items));
}

export async function stored(page: Page, name: string): Promise<string | null> {
  const [[key]] = (await keyed(page, { [name]: null })) as [[string, null]];
  return page.evaluate((k) => localStorage.getItem(k), key);
}
