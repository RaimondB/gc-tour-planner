// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test, type Page } from "@playwright/test";
import { importFiles } from "./import-files.js";
import { deleteToursAfterEach } from "./saved-tours.js";

/**
 * Every cache of a plan is drawn, even one outside the search circle.
 *
 * Repro: the opened tour's circle only covers its route, and the route layer
 * only knew the caches the search returned. A plan cache beyond the circle —
 * a skipped cache, or a stop the replan routes there — had no position and
 * was missing from the route and the map. Here the far cache is skipped (an
 * out-and-back spur) before and after a replan; either way it must be drawn.
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const NEAR = [
  { code: "GCOC01", at: [4.95, 52.4] },
  { code: "GCOC02", at: [4.9525, 52.4012] },
  { code: "GCOC03", at: [4.9478, 52.4015] },
] as const;
// ~1.1 km east: outside the ≥500 m circle around the saved route.
const FAR = { code: "GCOC09", at: [4.966, 52.4005] } as const;
const TOUR_NAME = "E2E tour with a skipped cache outside the circle";

function gpx(): Buffer {
  const wpts = [...NEAR, FAR]
    .map(
      ({ code, at }, i) => `
  <wpt lat="${at[1]}" lon="${at[0]}">
    <name>${code}</name>
    <groundspeak:cache id="${950 + i}" available="True" archived="False">
      <groundspeak:name>Outside circle ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
    )
    .join("");
  return Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP outside circle</name>
  <time>${new Date().toISOString()}</time>${wpts}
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

/** Codes of the stops (or skipped caches) the tour layer draws. */
async function drawnCodes(
  page: Page,
  sources: readonly string[],
): Promise<string[]> {
  return page.evaluate(async (sources) => {
    const map = (window as any).__gctp?.map;
    const codes: string[] = [];
    for (const id of sources) {
      const src = map?.getSource(id);
      if (!src) continue;
      const data = await src.getData();
      for (const f of data.features) {
        const p = f.properties ?? {};
        if (p.code) codes.push(String(p.code));
        if (p.codes) codes.push(...String(p.codes).split(/[,\s]+/));
      }
    }
    return codes;
  }, sources);
}
const stopCodes = (page: Page) =>
  drawnCodes(page, ["gctp-tour-stops", "gctp-tour-stops-collapsed"]);
const skippedCodes = (page: Page) => drawnCodes(page, ["gctp-tour-dropped"]);

deleteToursAfterEach((name) => name === TOUR_NAME);

test("a tour draws its plan caches outside the search circle", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await importFiles(page, {
    name: "outside-circle.gpx",
    mimeType: "application/gpx+xml",
    buffer: gpx(),
  });
  const list = await api<{ caches: { id: number; code: string }[] }>(
    page,
    `/caches?lng=${NEAR[0].at[0]}&lat=${NEAR[0].at[1]}&radiusM=3000`,
  );
  const ids = new Map(list.caches.map((c) => [c.code, c.id] as const));
  const farId = ids.get(FAR.code)!;
  expect(farId).toBeDefined();

  for (const t of (
    await api<{ id: string; name: string }[]>(page, "/tours")
  ).filter((t) => t.name === TOUR_NAME))
    await api(page, `/tours/${t.id}`, { method: "DELETE" });
  // A saved tour over the near caches that skipped the far one.
  const plan = await api<Record<string, unknown>>(page, "/tours/plan", {
    method: "POST",
    body: {
      cacheIds: NEAR.map((n) => ids.get(n.code)!),
      timePerCacheMinutes: 3,
    },
  });
  await api(page, "/tours", {
    method: "POST",
    body: {
      name: TOUR_NAME,
      plan: {
        ...plan,
        droppedCacheIds: [farId],
        droppedCaches: [{ id: farId, reason: "budget" }],
      },
    },
  });

  await page.goto("/tours");
  const row = page.locator(".tours-list__item").filter({ hasText: TOUR_NAME });
  await row.getByRole("button", { name: "Open" }).click();
  await expect
    .poll(() => stopCodes(page), { timeout: 15_000 })
    .toHaveLength(NEAR.length);
  await expect
    .poll(() => skippedCodes(page), { timeout: 15_000 })
    .toContain(FAR.code);

  await page
    .getByRole("button", { name: "Replan", exact: true })
    .filter({ visible: true })
    .first()
    .click();
  await expect(page.getByRole("button", { name: "Planning…" })).toHaveCount(0, {
    timeout: 20_000,
  });
  const codes = async () => [
    ...(await stopCodes(page)),
    ...(await skippedCodes(page)),
  ];
  await expect.poll(codes, { timeout: 20_000 }).toContain(FAR.code);
});
