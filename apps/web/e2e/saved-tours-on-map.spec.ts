// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { importFiles } from "./import-files.js";

/**
 * Saved tours recognizable on the map (ADR-0047). Reported on UAT: a dense
 * series showed on the map but never became a cluster — it was in a tour saved
 * minutes before, and nothing said so. Now the tour's caches carry a badge,
 * their popup names the tour, Pick a cluster says what discovery skips, and a
 * map control switches the drawing — all tours, walked or not walked (FR-M16).
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "smoke-pq.gpx");
const IN_TOUR = ["GCSMK01", "GCSMK02"];
const NOT_IN_TOUR = "GCSMK03";
const TOUR_NAME = "E2E saved tours on map";
const CENTER: [number, number] = [5.1214, 52.0907];

interface ApiInit {
  method?: string;
  body?: unknown;
}

/** Call the API from the page, with the session cookie + double-submit CSRF. */
async function api<T>(
  page: Page,
  path: string,
  init: ApiInit = {},
): Promise<T> {
  return page.evaluate(
    async ({ path, init }) => {
      const csrf = document.cookie
        .split("; ")
        .find((c) => c.startsWith("csrf="))
        ?.slice(5);
      const res = await fetch(`/api${path}`, {
        method: init.method ?? "GET",
        credentials: "include",
        headers: {
          ...(init.body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
          ...(csrf ? { "X-CSRF-Token": decodeURIComponent(csrf) } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      if (!res.ok)
        throw new Error(`${path} → ${res.status} ${await res.text()}`);
      return res.status === 204 ? null : res.json();
    },
    { path, init },
  ) as Promise<T>;
}

async function deleteFixtureTours(page: Page): Promise<void> {
  const tours = await api<{ id: string; name: string }[]>(page, "/tours");
  for (const t of tours.filter((t) => t.name === TOUR_NAME))
    await api(page, `/tours/${t.id}`, { method: "DELETE" });
}

/** Upload the fixture and save a tour over two of its three caches. */
async function saveFixtureTour(page: Page): Promise<Map<string, number>> {
  await importFiles(page, FIXTURE);
  const list = await api<{ caches: { id: number; code: string }[] }>(
    page,
    `/caches?lng=${CENTER[0]}&lat=${CENTER[1]}&radiusM=2000`,
  );
  const ids = new Map(list.caches.map((c) => [c.code, c.id] as const));
  await deleteFixtureTours(page);
  const plan = await api<unknown>(page, "/tours/plan", {
    method: "POST",
    body: {
      cacheIds: IN_TOUR.map((c) => ids.get(c)!),
      timePerCacheMinutes: 3,
    },
  });
  await api(page, "/tours", {
    method: "POST",
    body: { name: TOUR_NAME, plan },
  });
  return ids;
}

/** The `inSavedTour` flag of each fixture cache on the map. */
async function badges(page: Page): Promise<Record<string, number>> {
  return page.evaluate(async () => {
    const map = (window as any).__gctp.map;
    const data = await map.getSource("gctp-caches").getData();
    const out: Record<string, number> = {};
    for (const f of data.features)
      if (String(f.properties.code).startsWith("GCSMK"))
        out[f.properties.code] = f.properties.inSavedTour;
    return out;
  });
}

async function footprintNames(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const map = (window as any).__gctp.map;
    const src = map.getSource("gctp-saved-tours");
    if (!src || !map.getLayer("gctp-saved-tours-line")) return [];
    const data = await src.getData();
    return data.features.map((f: any) => f.properties.name);
  });
}

test("saved tours: badge, popup line, skipped note and the map control", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate((center) => {
    localStorage.setItem(
      "gctp:planner-settings",
      JSON.stringify({ version: 2, center }),
    );
    localStorage.setItem("gctp:ui:active-step", JSON.stringify("caches"));
  }, CENTER);
  await page.reload();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  const ids = await saveFixtureTour(page);
  await page.reload();
  await page.waitForFunction(
    () => (window as any).__gctp?.map?.getSource("gctp-caches"),
    null,
    { timeout: 20_000 },
  );

  // The tour's caches carry the badge; the other cache doesn't.
  await expect
    .poll(() => badges(page), { timeout: 15_000 })
    .toEqual({ GCSMK01: 1, GCSMK02: 1, [NOT_IN_TOUR]: 0 });
  await expect
    .poll(() => footprintNames(page), { timeout: 15_000 })
    .toContain(TOUR_NAME);

  // The popup of a badged cache names the tour.
  await page.waitForFunction(
    () => !(window as any).__gctp.map.isMoving(),
    null,
    { timeout: 10_000 },
  );
  const at = await page.evaluate(() => {
    const map = (window as any).__gctp.map;
    const p = map.project([5.125, 52.093]); // GCSMK02
    const box = map.getCanvas().getBoundingClientRect();
    return { x: box.x + p.x, y: box.y + p.y };
  });
  await page.mouse.click(at.x, at.y);
  const popup = page.locator(".maplibregl-popup");
  await expect(popup).toContainText(`In saved tour: “${TOUR_NAME}”`);
  await expect(popup.getByRole("button", { name: "Open" })).toBeVisible();
  await popup.locator(".maplibregl-popup-close-button").click();

  // Pick a cluster says which caches discovery skips, and why.
  await page.getByRole("button", { name: /Pick a cluster/ }).click();
  const note = page.getByRole("note").filter({ hasText: "skipped" });
  await expect(note).toContainText(
    `2 caches skipped — already in saved tour “${TOUR_NAME}”`,
  );

  // The map control hides the drawing and the badges; the note stays.
  const control = page.getByRole("button", { name: "Saved tours" });
  const choose = async (label: RegExp) => {
    await control.click();
    await page.getByRole("menuitemradio", { name: label }).click();
  };
  await control.click();
  await expect(
    page.getByRole("menuitemradio", { name: /^All saved tours/ }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await choose(/^Hide saved tours/);
  await expect.poll(() => footprintNames(page)).toEqual([]);
  await expect
    .poll(() => badges(page))
    .toEqual({ GCSMK01: 0, GCSMK02: 0, [NOT_IN_TOUR]: 0 });
  await expect(note).toBeVisible();

  // The walked filter (FR-M16): the fixture tour has no walks, so "Walked"
  // draws nothing and "Not walked" draws it, badges included.
  await choose(/^Walked/);
  await expect.poll(() => footprintNames(page)).toEqual([]);
  await expect
    .poll(() => badges(page))
    .toEqual({ GCSMK01: 0, GCSMK02: 0, [NOT_IN_TOUR]: 0 });
  await choose(/^Not walked/);
  await expect.poll(() => footprintNames(page)).toContain(TOUR_NAME);
  await expect
    .poll(() => badges(page))
    .toEqual({ GCSMK01: 1, GCSMK02: 1, [NOT_IN_TOUR]: 0 });

  // …and Open in the note opens the tour.
  await choose(/^All saved tours/);
  await note.getByRole("button", { name: "Open" }).first().click();
  await expect(page.getByRole("heading", { name: "Planned loop" })).toBeVisible(
    {
      timeout: 15_000,
    },
  );
  expect(ids.size).toBeGreaterThanOrEqual(3);

  await deleteFixtureTours(page);
});
