// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test, type Page } from "@playwright/test";
import { importFiles } from "./import-files.js";
import { deleteToursAfterEach } from "./saved-tours.js";

/**
 * Groups of overlapping stops in an opened saved tour (FR-P2.6): a group fades
 * when every stop in it is found, and marking a cache found in its popup
 * updates the stop, its group and the still-to-find line without a reload.
 *
 * Two pods of three caches: each pod is one group zoomed out and three stops
 * zoomed in. The GPX is built at run time with the current timestamp, so each
 * run's import is newer than the last one's (see tour-unavailable-caches).
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const TOUR_NAME = "E2E found stop groups";
const POD_A = ["GCFSG01", "GCFSG02", "GCFSG03"];
const POD_B = ["GCFSG04", "GCFSG05", "GCFSG06"];
const CODES = [...POD_A, ...POD_B];
const AT: Record<string, [number, number]> = {
  GCFSG01: [5.4, 52.2],
  GCFSG02: [5.4004, 52.2],
  GCFSG03: [5.4002, 52.20025],
  GCFSG04: [5.408, 52.202],
  GCFSG05: [5.4084, 52.202],
  GCFSG06: [5.4082, 52.20225],
};
const MIDDLE: [number, number] = [5.4042, 52.2011];
const ZOOMED_OUT = 14.5;
const ZOOMED_IN = 18;

function gpx(time: Date, archived: string | null): Buffer {
  const wpts = CODES.map(
    (code, i) => `
  <wpt lat="${AT[code]![1]}" lon="${AT[code]![0]}">
    <name>${code}</name>
    <groundspeak:cache id="${950 + i}" available="True" archived="${code === archived ? "True" : "False"}">
      <groundspeak:name>Stop group ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
  ).join("");
  return Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP stop groups</name>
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

/** Collapsed groups as `{ "GCFSG01,GCFSG02,GCFSG03": found }`. */
async function groups(page: Page): Promise<Record<string, number>> {
  return page.evaluate(async () => {
    const src = (window as any).__gctp?.map?.getSource(
      "gctp-tour-stops-collapsed",
    );
    const out: Record<string, number> = {};
    for (const f of (await src?.getData())?.features ?? [])
      out[String(f.properties.codes).split(",").sort().join(",")] =
        f.properties.found;
    return out;
  });
}

/** Separate stops as `{ GCFSG01: found }`. */
async function stops(page: Page): Promise<Record<string, number>> {
  return page.evaluate(async () => {
    const src = (window as any).__gctp?.map?.getSource("gctp-tour-stops");
    const out: Record<string, number> = {};
    for (const f of (await src?.getData())?.features ?? [])
      out[f.properties.code] = f.properties.found;
    return out;
  });
}

async function look(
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

/** Wait for the opened tour's stops and for the map to finish fitting it. */
async function tourDrawn(page: Page): Promise<void> {
  await expect
    .poll(
      async () =>
        [
          ...Object.keys(await stops(page)),
          ...Object.keys(await groups(page)).flatMap((g) => g.split(",")),
        ].length,
      { timeout: 15_000 },
    )
    .toBe(CODES.length);
  await expect(page.locator(".tour-find-status")).toBeAttached();
  await page.waitForFunction(() => !(window as any).__gctp.map.isMoving());
}

/** Tap a stop zoomed in, use its popup's button, and close the popup again. */
async function toggleInPopup(
  page: Page,
  code: string,
  button: "Mark as found" | "Unmark as found",
): Promise<void> {
  await look(page, AT[code]!, ZOOMED_IN);
  await expect.poll(async () => code in (await stops(page))).toBe(true);
  // The tap needs the marker drawn at its new place.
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
  }, AT[code]!);
  await page.mouse.click(at.x, at.y);
  const popup = page.locator(".maplibregl-popup");
  await expect(popup).toContainText(code);
  await popup.getByRole("button", { name: button, exact: true }).click();
  await expect(
    popup.getByRole("button", {
      name: button === "Mark as found" ? "Unmark as found" : "Mark as found",
      exact: true,
    }),
  ).toBeVisible();
  await popup.locator(".maplibregl-popup-close-button").click();
  await expect
    .poll(async () => (await stops(page))[code])
    .toBe(button === "Mark as found" ? 1 : 0);
  // Refreshing the tour must not re-fit the map under the user.
  await page.waitForTimeout(800);
  expect(
    await page.evaluate(() => (window as any).__gctp.map.getZoom()),
  ).toBeCloseTo(ZOOMED_IN, 5);
}

deleteToursAfterEach((name) => name === TOUR_NAME);

const A = POD_A.join(",");
const B = POD_B.join(",");

// With found caches hidden, the search leaves them out and the tour's own copy
// is what the map and the popup have to go by; both must know the find.
for (const [size, hideFound, use] of [
  ["desktop", true, { viewport: { width: 1280, height: 800 } }],
  [
    "phone",
    false,
    { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true },
  ],
] as const) {
  test.describe(size, () => {
    test.use(use);

    test("a group of stops fades once all its caches are found", async ({
      page,
    }) => {
      // Reloads, reopens and two imports: well over the default 30 s on CI.
      test.setTimeout(120_000);
      await page.goto("/");
      await page.evaluate(
        ({ center, excludeFound }) => {
          localStorage.setItem("gctp:ui:sheet-snap", JSON.stringify("peek"));
          localStorage.setItem(
            "gctp:planner-settings",
            JSON.stringify({
              version: 2,
              center,
              profile: { filters: { excludeFound } },
            }),
          );
        },
        { center: MIDDLE, excludeFound: hideFound },
      );
      await page.reload();
      await expect(page.locator(".maplibregl-canvas")).toBeVisible({
        timeout: 15_000,
      });
      const now = Date.now();
      await importFiles(page, {
        name: `stop-groups-${size}-a.gpx`,
        mimeType: "application/gpx+xml",
        buffer: gpx(new Date(now), null),
      });
      const list = await api<{ caches: { id: number; code: string }[] }>(
        page,
        `/caches?lng=${MIDDLE[0]}&lat=${MIDDLE[1]}&radiusM=1000`,
      );
      const ids = new Map(list.caches.map((c) => [c.code, c.id] as const));
      expect(CODES.every((c) => ids.has(c))).toBe(true);
      const setFound = (code: string, found: boolean) =>
        api(page, `/caches/${ids.get(code)}/finds`, {
          method: found ? "POST" : "DELETE",
        });

      for (const t of (
        await api<{ id: string; name: string }[]>(page, "/tours")
      ).filter((t) => t.name === TOUR_NAME))
        await api(page, `/tours/${t.id}`, { method: "DELETE" });
      for (const code of CODES) await setFound(code, false);
      const plan = await api<{ orderedCacheIds: number[] }>(
        page,
        "/tours/plan",
        {
          method: "POST",
          body: {
            cacheIds: CODES.map((c) => ids.get(c)!),
            timePerCacheMinutes: 3,
          },
        },
      );
      expect(plan.orderedCacheIds).toHaveLength(CODES.length);
      await api(page, "/tours", {
        method: "POST",
        body: { name: TOUR_NAME, plan },
      });
      // Pod A all found; pod B all but its last.
      for (const code of [...POD_A, "GCFSG04", "GCFSG05"])
        await setFound(code, true);

      const open = async () => {
        await page.goto("/tours");
        await page
          .locator(".tours-list__item")
          .filter({ hasText: TOUR_NAME })
          .getByRole("button", { name: "Open" })
          .click({ timeout: 15_000 });
        await tourDrawn(page);
        await look(page, MIDDLE, ZOOMED_OUT);
      };
      const stillToFind = page.locator(".tour-find-status");

      await open();
      await expect.poll(() => groups(page)).toEqual({ [A]: 1, [B]: 0 });
      await expect(stillToFind).toContainText("1 of 6");

      // The disc really uses it, whichever way it is drawn.
      const opacity = await page.evaluate(() => {
        const map = (window as any).__gctp.map;
        const id = "gctp-tour-stops-collapsed-circle";
        return map.getPaintProperty(
          id,
          map.getLayer(id).type === "symbol"
            ? "icon-opacity"
            : "circle-opacity",
        );
      });
      expect(opacity).toEqual(["case", ["==", ["get", "found"], 1], 0.45, 1]);

      // Marking the last one in its popup fades pod B at once, no reload.
      await toggleInPopup(page, "GCFSG06", "Mark as found");
      await look(page, MIDDLE, ZOOMED_OUT);
      await expect.poll(() => groups(page)).toEqual({ [A]: 1, [B]: 1 });
      await expect(stillToFind).toContainText("All caches of this tour");

      // Reloading and reopening from My Tours show the same.
      await page.reload();
      await tourDrawn(page);
      await look(page, MIDDLE, ZOOMED_OUT);
      await expect.poll(() => groups(page)).toEqual({ [A]: 1, [B]: 1 });
      await open();
      await expect.poll(() => groups(page)).toEqual({ [A]: 1, [B]: 1 });

      // Unmarking, in a new popup, brings the group back to normal.
      await toggleInPopup(page, "GCFSG06", "Unmark as found");
      await look(page, MIDDLE, ZOOMED_OUT);
      await expect.poll(() => groups(page)).toEqual({ [A]: 1, [B]: 0 });
      await expect(stillToFind).toContainText("1 of 6");

      // Archived without ever being found: the tour is done, the group stays.
      await importFiles(page, {
        name: `stop-groups-${size}-b.gpx`,
        mimeType: "application/gpx+xml",
        buffer: gpx(new Date(now + 1_000), "GCFSG06"),
      });
      await open();
      await expect.poll(() => groups(page)).toEqual({ [A]: 1, [B]: 0 });

      for (const code of CODES) await setFound(code, false);
    });
  });
}
