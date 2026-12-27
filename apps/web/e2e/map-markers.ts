// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Locator, Page } from "@playwright/test";
import { expect } from "./account.js";

/** What the map shows of caches and stops, read through `window.__gctp`. */

const SOURCES = {
  /** The stops of the shown tour that don't overlap another one. */
  stops: ["gctp-tour-stops", "found"],
  /** Every cache on the map, a tour's stops included. */
  caches: ["gctp-caches", "foundByMe"],
} as const;

/** As `{ GCTEST1: 1 }`; 1 when found, which is drawn faded. */
export async function foundOnMap(
  page: Page,
  what: keyof typeof SOURCES,
): Promise<Record<string, number>> {
  return page.evaluate(async ([source, found]) => {
    const src = (window as any).__gctp?.map?.getSource(source);
    const out: Record<string, number> = {};
    for (const f of (await src?.getData())?.features ?? [])
      out[f.properties.code] = f.properties[found];
    return out;
  }, SOURCES[what]);
}

export async function look(
  page: Page,
  center: [number, number],
  zoom: number,
): Promise<void> {
  await page.evaluate(
    ({ center, zoom }) => {
      const map = (window as any).__gctp.map;
      map.stop();
      map.jumpTo({ center, zoom });
    },
    { center, zoom },
  );
}

/**
 * "© OpenStreetMap contributors" is written out on the map, and nothing lies
 * over any part of it.
 */
export async function expectMapCredit(page: Page): Promise<void> {
  const credit = page.locator(".map-view .maplibregl-ctrl-attrib");
  await expect(credit).toHaveText(/© OpenStreetMap contributors/, {
    timeout: 15_000,
  });
  await expect
    .poll(() =>
      credit.evaluate((el) => {
        const { left, right, top, bottom, width } = el.getBoundingClientRect();
        if (width <= 100) return false;
        for (let x = left + 2; x < right; x += 6)
          for (const y of [top + 2, (top + bottom) / 2, bottom - 2])
            if (!el.contains(document.elementFromPoint(x, y))) return false;
        return true;
      }),
    )
    .toBe(true);
}

/** Tap a cache that is in view, once it is drawn; returns its window. */
export async function openCacheWindow(
  page: Page,
  code: string,
  lngLat: [number, number],
): Promise<Locator> {
  await page.waitForFunction(
    (code) => {
      const map = (window as any).__gctp.map;
      return map
        .queryRenderedFeatures(undefined, { layers: ["gctp-caches-hit"] })
        .some((f: any) => f.properties.code === code);
    },
    code,
    { timeout: 15_000 },
  );
  const at = await page.evaluate((lngLat) => {
    const map = (window as any).__gctp.map;
    const p = map.project(lngLat);
    const box = map.getCanvas().getBoundingClientRect();
    return { x: box.x + p.x, y: box.y + p.y };
  }, lngLat);
  await page.mouse.click(at.x, at.y);
  const popup = page.locator(".maplibregl-popup");
  await expect(popup).toContainText(code);
  return popup;
}

export async function closeCacheWindow(popup: Locator): Promise<void> {
  await popup.locator(".maplibregl-popup-close-button").click();
  await expect(popup).toHaveCount(0);
}
