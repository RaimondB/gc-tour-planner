// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test, type Page } from "@playwright/test";
import { importFiles } from "./import-files.js";
import { deleteToursAfterEach } from "./saved-tours.js";

/**
 * A saved tour whose cache is archived later (ADR-0056): My Tours flags it and
 * lists it under *Needs update*; the opened tour says which caches are gone
 * and *Replan without them* + *Save changes* updates it.
 *
 * The GPX is built at run time with the current timestamp: an import never
 * overwrites newer data, so a fixed file couldn't un-archive the cache on the
 * next run. Its caches sit far from the other specs' search area.
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const CODES = ["GCTH01", "GCTH02", "GCTH03"];
const ARCHIVED = "GCTH02";
const TOUR_NAME = "E2E tour with an archived cache";
const AT: [number, number][] = [
  [4.895, 52.37],
  [4.898, 52.3715],
  [4.8925, 52.3722],
];

function gpx(time: Date, archived: string | null): Buffer {
  const wpts = CODES.map(
    (code, i) => `
  <wpt lat="${AT[i]![1]}" lon="${AT[i]![0]}">
    <name>${code}</name>
    <groundspeak:cache id="${900 + i}" available="True" archived="${code === archived ? "True" : "False"}">
      <groundspeak:name>Tour health ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
  ).join("");
  return Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP tour health</name>
  <time>${time.toISOString()}</time>${wpts}
</gpx>`);
}

async function api<T>(
  page: Page,
  path: string,
  init: { method?: string; body?: unknown } = {},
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

deleteToursAfterEach((name) => name === TOUR_NAME);

test("a tour with an archived cache is flagged and replanned without it", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  const now = Date.now();
  await importFiles(page, {
    name: "tour-health-a.gpx",
    mimeType: "application/gpx+xml",
    buffer: gpx(new Date(now), null),
  });
  const list = await api<{ caches: { id: number; code: string }[] }>(
    page,
    `/caches?lng=${AT[0]![0]}&lat=${AT[0]![1]}&radiusM=1000`,
  );
  const ids = new Map(list.caches.map((c) => [c.code, c.id] as const));
  expect(CODES.every((c) => ids.has(c))).toBe(true);

  for (const t of (
    await api<{ id: string; name: string }[]>(page, "/tours")
  ).filter((t) => t.name === TOUR_NAME))
    await api(page, `/tours/${t.id}`, { method: "DELETE" });
  const plan = await api<unknown>(page, "/tours/plan", {
    method: "POST",
    body: { cacheIds: CODES.map((c) => ids.get(c)!), timePerCacheMinutes: 3 },
  });
  const saved = await api<{ id: string }>(page, "/tours", {
    method: "POST",
    body: { name: TOUR_NAME, plan },
  });

  // A newer pocket query archives one of the tour's caches.
  await importFiles(page, {
    name: "tour-health-b.gpx",
    mimeType: "application/gpx+xml",
    buffer: gpx(new Date(now + 1_000), ARCHIVED),
  });

  await page.goto("/tours");
  const row = page.locator(".tours-list__item").filter({ hasText: TOUR_NAME });
  await expect(row.locator(".badge--warn")).toHaveText(/1 cache archived/);
  await page.getByRole("button", { name: /^Needs update \(\d+\)$/ }).click();
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: "Open" }).click();
  const notice = page
    .getByRole("status")
    .filter({ hasText: "1 cache archived" });
  await expect(notice).toBeVisible({ timeout: 15_000 });
  await notice.getByRole("button", { name: "Replan without them" }).click();
  await page.getByRole("button", { name: /Save changes/ }).click();

  const stored = () =>
    api<{
      plan: { orderedCacheIds: number[] };
      unavailableCaches: unknown[];
    }>(page, `/tours/${saved.id}`);
  await expect
    .poll(async () => (await stored()).unavailableCaches, { timeout: 15_000 })
    .toEqual([]);
  const after = await stored();
  expect(after.plan.orderedCacheIds).not.toContain(ids.get(ARCHIVED));
  expect(after.plan.orderedCacheIds).toHaveLength(2);
});
