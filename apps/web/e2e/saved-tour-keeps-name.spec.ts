// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test, type Page } from "@playwright/test";
import { importFiles } from "./import-files.js";

/**
 * A saved tour keeps its name (ADR-0036, FR-P2.4): opening, reloading,
 * replanning and *Save changes* never rename it, also when the new route is
 * around another place than the one it was named after.
 *
 * The dev database may hold no OSM places, so the test sets the place label on
 * the real plan responses; which place the server picks is covered by the
 * places integration tests.
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const CODES = ["GCKNM01", "GCKNM02", "GCKNM03"];
const AT: [number, number][] = [
  [6.09, 52.51],
  [6.093, 52.5115],
  [6.0875, 52.5122],
];
const OLD_PLACE = "Marketbridge";
const NEW_PLACE = "Elmwick";
const TOUR_NAME = `${OLD_PLACE} — 1.5 km · 3 caches`;

interface Plan {
  orderedCacheIds: number[];
  placeLabel?: string;
}

function gpx(): Buffer {
  const wpts = CODES.map(
    (code, i) => `
  <wpt lat="${AT[i]![1]}" lon="${AT[i]![0]}">
    <name>${code}</name>
    <groundspeak:cache id="${970 + i}" available="True" archived="False">
      <groundspeak:name>Keeps name ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
  ).join("");
  return Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP keeps name</name>
  <time>${new Date().toISOString()}</time>${wpts}
</gpx>`);
}

/** Outside the page, so that it also works when the page is stuck. */
async function api<T>(
  page: Page,
  path: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  const csrf = (await page.context().cookies()).find((c) => c.name === "csrf");
  const res = await page.request.fetch(`/api${path}`, {
    method,
    data,
    headers: csrf ? { "X-CSRF-Token": decodeURIComponent(csrf.value) } : {},
  });
  if (!res.ok())
    throw new Error(`${path} → ${res.status()} ${await res.text()}`);
  return (res.status() === 204 ? null : await res.json()) as T;
}

async function deleteTours(page: Page): Promise<void> {
  const tours = await api<{ id: string; name: string }[]>(page, "/tours");
  // By place: a tour this test finds renamed must go too.
  for (const t of tours.filter((t) =>
    [OLD_PLACE, NEW_PLACE].some((place) => t.name.startsWith(`${place} — `)),
  ))
    await api(page, `/tours/${t.id}`, "DELETE");
}

// Runs after a failure too: a leftover tour would show up in other specs.
test.afterEach(async ({ page }) => {
  await deleteTours(page);
});

test("a saved tour keeps its name when a replan ends up around another place", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await deleteTours(page);
  await importFiles(page, {
    name: "keeps-name.gpx",
    mimeType: "application/gpx+xml",
    buffer: gpx(),
  });
  const list = await api<{ caches: { id: number; code: string }[] }>(
    page,
    `/caches?lng=${AT[0]![0]}&lat=${AT[0]![1]}&radiusM=1000`,
  );
  const cacheIds = list.caches
    .filter((c) => CODES.includes(c.code))
    .map((c) => c.id);
  expect(cacheIds).toHaveLength(CODES.length);
  const plan = await api<Plan>(page, "/tours/plan", "POST", {
    cacheIds,
    timePerCacheMinutes: 3,
  });
  const saved = await api<{ id: string }>(page, "/tours", "POST", {
    name: TOUR_NAME,
    plan: { ...plan, placeLabel: OLD_PLACE },
  });
  const stored = () =>
    api<{ name: string; plan: Plan }>(page, `/tours/${saved.id}`);
  expect((await stored()).plan.placeLabel).toBe(OLD_PLACE);

  const row = page.locator(".tours-list__item").filter({ hasText: TOUR_NAME });
  await page.goto("/tours");
  await row.getByRole("button", { name: "Open" }).click();
  const replan = page.getByRole("button", { name: "Replan" }).first();
  await expect(replan).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(replan).toBeVisible({ timeout: 15_000 });
  expect((await stored()).name).toBe(TOUR_NAME);

  await page.route("**/tours/plan", async (route) => {
    const response = await route.fetch();
    const replanned = (await response.json()) as Plan;
    await route.fulfill({
      response,
      json: { ...replanned, placeLabel: NEW_PLACE },
    });
  });

  const planned = page.waitForResponse(
    (r) => r.url().endsWith("/tours/plan") && r.request().method() === "POST",
  );
  await replan.click();
  expect(((await (await planned).json()) as Plan).placeLabel).toBe(NEW_PLACE);
  await page.getByRole("button", { name: /Save changes/ }).click();

  // The new route is stored, under the old name.
  await expect
    .poll(async () => (await stored()).plan.placeLabel, { timeout: 15_000 })
    .toBe(NEW_PLACE);
  expect((await stored()).name).toBe(TOUR_NAME);
  await page.goto("/tours");
  await expect(row).toHaveCount(1);
});
