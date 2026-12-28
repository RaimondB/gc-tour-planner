// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { importBeforeOpening } from "./import-files.js";
import { apiOutsidePage, csrfHeader } from "./saved-tours.js";
import { storeBeforeOpening } from "./stored-settings.js";

/**
 * Import a walk (FR-A1–FR-A5, ADR-0044): from a saved tour on My tours, the
 * dialog reads a recorded GPX, lists the caches it visited, asks for the walks
 * consent the first time, stores the walk; the list says the tour was walked
 * and the opened tour shows the Walks section and the walked track.
 *
 * The walk is synthetic (generated below) — a real walk is personal location
 * data. Runs against the dev stack with `VITE_E2E=1`. The map moves without
 * animation and has no background: drawing it in software takes most of the
 * time on a busy machine, and every click waits for it.
 */

test.use({ contextOptions: { reducedMotion: "reduce" } });

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "smoke-pq.gpx");
const IN_TOUR = ["GCSMK01", "GCSMK02"];
const TOUR_NAME = "E2E walk import";
/** One transparent pixel. */
const BLANK_TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64",
);
const CENTER: [number, number] = [5.1214, 52.0907];
const GCSMK01: [number, number] = [5.1214, 52.0907];
const GCSMK02: [number, number] = [5.125, 52.093];

/** A 1 Hz walk: in from the south-west, 4 min at GCSMK01, 3 min at GCSMK02, back. */
function walkGpx(): string {
  // In the future: the fixture caches are then data from before the walk, so
  // outcomes wait for a sync after it.
  const start = Date.UTC(2030, 5, 1, 9);
  const legs: { to: [number, number]; pauseS: number }[] = [
    { to: GCSMK01, pauseS: 240 },
    { to: GCSMK02, pauseS: 180 },
    { to: [5.119, 52.0885], pauseS: 0 },
  ];
  let pos: [number, number] = [5.119, 52.0885];
  let t = 0;
  const pts: string[] = [];
  const push = (p: [number, number]) =>
    pts.push(
      `<trkpt lat="${p[1].toFixed(6)}" lon="${p[0].toFixed(6)}"><time>${new Date(start + t++ * 1000).toISOString()}</time></trkpt>`,
    );
  for (const leg of legs) {
    const dx = (leg.to[0] - pos[0]) * 68_600;
    const dy = (leg.to[1] - pos[1]) * 111_250;
    const steps = Math.ceil(Math.hypot(dx, dy) / 1.3);
    for (let i = 0; i < steps; i += 1)
      push([
        pos[0] + ((leg.to[0] - pos[0]) * i) / steps,
        pos[1] + ((leg.to[1] - pos[1]) * i) / steps,
      ]);
    pos = leg.to;
    for (let s = 0; s < leg.pauseS; s += 1) push(pos);
  }
  push(pos);
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="e2e" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>E2E morning walk</name><trkseg>
${pts.join("\n")}
</trkseg></trk></gpx>`;
}

/**
 * Blank tiles, not refused ones: with every tile refused, a map that was moved
 * early sometimes never sent its load event here. The cause isn't known.
 */
async function blankBackground(page: Page): Promise<void> {
  await page.route("https://tile.openstreetmap.org/**", (r) =>
    r.fulfill({ contentType: "image/png", body: BLANK_TILE }),
  );
}

async function mapSettled(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const m = (window as any).__gctp.map;
          const at = () => `${m.getCenter().toArray().join()},${m.getZoom()}`;
          const before = at();
          await new Promise((r) => setTimeout(r, 400));
          return !m.isMoving() && at() === before;
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
}

/** Tap the saved tour's footprint where no marker sits. */
async function openByFootprint(page: Page, tourId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            (window as any).__gctp.map
              .queryRenderedFeatures({ layers: ["gctp-saved-tours-hit"] })
              .some((f: any) => f.properties?.id === id),
          tourId,
        ),
      { timeout: 20_000 },
    )
    .toBe(true);
  await mapSettled(page);
  const tap = await page.evaluate((id) => {
    const m = (window as any).__gctp.map;
    const rect = m.getCanvas().getBoundingClientRect();
    const markers = [
      "gctp-caches-hit",
      "gctp-al-adventure-circle",
      "gctp-parking-circle",
    ].filter((l) => m.getLayer(l));
    for (const f of m.queryRenderedFeatures({
      layers: ["gctp-saved-tours-hit"],
    })) {
      if (f.properties?.id !== id || f.geometry.type !== "LineString") continue;
      const c = f.geometry.coordinates;
      for (let i = 0; i + 1 < c.length; i++) {
        for (const k of [0.5, 0.25, 0.75]) {
          const p = m.project([
            c[i][0] + (c[i + 1][0] - c[i][0]) * k,
            c[i][1] + (c[i + 1][1] - c[i][1]) * k,
          ]);
          if (
            p.x < 30 ||
            p.y < 80 ||
            p.x > rect.width - 30 ||
            p.y > rect.height - 30
          )
            continue;
          if (m.queryRenderedFeatures([p.x, p.y], { layers: markers }).length)
            continue;
          return { x: rect.left + p.x, y: rect.top + p.y };
        }
      }
    }
    return null;
  }, tourId);
  expect(tap, "a footprint point clear of markers").not.toBeNull();
  await page.mouse.click(tap!.x, tap!.y);
}

/** The fixture caches' ids, and a tour saved over two of them. */
async function saveFixtureTour(
  page: Page,
): Promise<{ tourId: string; ids: Map<string, number> }> {
  await importBeforeOpening(page, FIXTURE);
  const list = await apiOutsidePage<{ caches: { id: number; code: string }[] }>(
    page,
    `/caches?lng=${CENTER[0]}&lat=${CENTER[1]}&radiusM=2000`,
  );
  const ids = new Map(list.caches.map((c) => [c.code, c.id] as const));
  const plan = await apiOutsidePage(page, "/tours/plan", "POST", {
    cacheIds: IN_TOUR.map((c) => ids.get(c)!),
    timePerCacheMinutes: 3,
  });
  const tour = await apiOutsidePage<{ id: string }>(page, "/tours", "POST", {
    name: TOUR_NAME,
    plan,
  });
  return { tourId: tour.id, ids };
}

/** The outcome of each visit of the tour's only walk, by cache code. */
async function outcomes(
  page: Page,
  { tourId, ids }: { tourId: string; ids: Map<string, number> },
): Promise<Record<string, string>> {
  const walks = await apiOutsidePage<
    { stats: { visits: { cacheId: number; outcome: string }[] } }[]
  >(page, `/tours/${tourId}/activities`);
  expect(walks).toHaveLength(1);
  const codes = new Map([...ids].map(([code, id]) => [id, code] as const));
  return Object.fromEntries(
    walks[0]!.stats.visits.map((v) => [
      codes.get(v.cacheId) ?? v.cacheId,
      v.outcome,
    ]),
  );
}

test("import a walk on a saved tour: consent, visits, and the tour shows it", async ({
  page,
}) => {
  const saved = await saveFixtureTour(page);

  const dir = mkdtempSync(join(tmpdir(), "gctp-walk-"));
  const walkFile = join(dir, "walk.gpx");
  writeFileSync(walkFile, walkGpx());

  await blankBackground(page);
  await page.goto("/tours");
  await page
    .getByRole("button", { name: `Import a walk of ${TOUR_NAME}` })
    .click();
  const dialog = page.getByRole("dialog", { name: "Import a walk" });
  await dialog.locator('input[type="file"]').setInputFiles(walkFile);

  await expect(dialog).toContainText("E2E morning walk");
  await expect(
    dialog.getByRole("radio", { name: new RegExp(TOUR_NAME) }),
  ).toBeChecked();
  const visits = dialog.locator(".walk-visits__row");
  await expect(visits.filter({ hasText: "GCSMK01" })).toContainText("min");
  await expect(visits.filter({ hasText: "GCSMK02" })).toBeVisible();
  // Outcomes aren't asked: they follow the next sync.
  await expect(visits.filter({ hasText: "GCSMK01" })).toContainText(
    "Not synced yet",
  );

  // First import: saving needs the walks consent.
  const save = dialog.getByRole("button", { name: "Save walk" });
  await expect(save).toBeDisabled();
  await dialog
    .getByRole("checkbox", {
      name: /I agree to GCTP storing my imported walks/,
    })
    .check();
  await save.click();
  await expect(dialog).toBeHidden();

  const row = page.locator(".tours-list__item").filter({ hasText: TOUR_NAME });
  await expect(row).toContainText("walked 1×");

  expect(await outcomes(page, saved)).toEqual({
    GCSMK01: "pending",
    GCSMK02: "pending",
  });

  await row.getByRole("button", { name: "Open" }).click();
  const walks = page
    .getByRole("region", { name: "Walks" })
    .locator(".tour-walks__item");
  await expect(walks).toHaveCount(1, { timeout: 15_000 });
  await expect(walks).toContainText("0 found");
});

test("the opened tour shows its walk: the Walks section and the walked track", async ({
  page,
}) => {
  const saved = await saveFixtureTour(page);
  const headers = await csrfHeader(page);
  const consent = await page.request.post("/api/privacy/consents/walks", {
    headers,
  });
  expect(consent.ok(), await consent.text()).toBe(true);
  const walk = await page.request.post("/api/activities", {
    multipart: {
      file: {
        name: "walk.gpx",
        mimeType: "application/gpx+xml",
        buffer: Buffer.from(walkGpx()),
      },
      tourId: saved.tourId,
      outcomes: "[]", // as the dialog sends it
    },
    headers,
  });
  expect(walk.ok(), await walk.text()).toBe(true);

  await blankBackground(page);
  await storeBeforeOpening(page, {
    "planner-settings": {
      version: 2,
      center: CENTER,
      display: { showSavedTours: true },
    },
    "ui:active-step": '"clusters"',
  });

  // Opened by tapping its footprint; the import test opens it from My tours.
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  // The app draws its own layers only after the map's load event.
  await page.waitForFunction(() => {
    const map = (window as any).__gctp?.map;
    return map?.getSource("gctp-saved-tours") && map.loaded();
  });
  await page.evaluate(
    (c) => (window as any).__gctp.map.jumpTo({ center: c, zoom: 16 }),
    [(GCSMK01[0] + GCSMK02[0]) / 2, (GCSMK01[1] + GCSMK02[1]) / 2],
  );
  await openByFootprint(page, saved.tourId);
  const section = page.getByRole("region", { name: "Walks" });
  await expect(section).toBeVisible({ timeout: 15_000 });
  await expect(section).toContainText("0 found");
  // Didn't find is set by hand in the Walks section.
  await section.locator(".tour-walks__row .link-button").click();
  await section
    .getByRole("combobox", { name: "Outcome for GCSMK02" })
    .selectOption("dnf");
  await expect
    .poll(() => outcomes(page, saved))
    .toEqual({ GCSMK01: "pending", GCSMK02: "dnf" });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const src = (window as any).__gctp?.map?.getSource(
          "gctp-walked-track-src",
        );
        return src ? (await src.getData()).features.length : 0;
      }),
    )
    .toBe(1);
});

/**
 * A browser reports no change when the same file is chosen again.
 * `setInputFiles` hides that, because it sends the event itself; the browser's
 * own command doesn't.
 */
async function chooseLikeAUser(page: Page, input: Locator, path: string) {
  const chooser = page.waitForEvent("filechooser");
  await input.click();
  await chooser;
  await input.evaluate((el) => el.setAttribute("data-e2e", "chosen"));
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument");
  const { nodeId } = await cdp.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: "[data-e2e=chosen]",
  });
  await cdp.send("DOM.setFileInputFiles", { nodeId, files: [path] });
  await cdp.detach();
}

test("the same walk file can be chosen again after a refusal", async ({
  page,
}) => {
  const refusal =
    "Too many imports at once. Wait until one is ready, then try again.";
  await page.route(
    "**/api/activities/preview",
    (route) =>
      route.fulfill({
        status: 429,
        json: { statusCode: 429, code: "too_many_imports", message: refusal },
      }),
    { times: 1 },
  );
  const walkFile = join(mkdtempSync(join(tmpdir(), "gctp-walk-")), "walk.gpx");
  writeFileSync(walkFile, walkGpx());

  await page.goto("/tours");
  await page.getByRole("button", { name: "Import a walk" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Import a walk" });
  const input = dialog.locator('input[type="file"]');
  await chooseLikeAUser(page, input, walkFile);
  await expect(dialog.getByRole("alert")).toHaveText(refusal);

  await chooseLikeAUser(page, input, walkFile);
  await expect(dialog).toContainText("E2E morning walk");
  await expect(dialog.getByRole("alert")).toBeHidden();
});
