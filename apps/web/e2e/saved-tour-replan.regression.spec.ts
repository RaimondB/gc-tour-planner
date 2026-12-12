// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "replan-repro.gpx");
const FIXTURE_CODES = ["GCE2RP1", "GCE2RP2", "GCE2RP3", "GCE2RP4", "GCE2RP5"];
const FIXTURE_CENTER: [number, number] = [5.9238, 51.9502];
const TOUR_NAME = "E2E replan repro";

/**
 * Regression (reported on UAT, 2026-11-29): open a saved tour, set a time limit,
 * press Replan, tap a cache the replan skipped → the app flipped back to the
 * stored tour. The replanned tour's own dashed footprint (SavedToursLayer)
 * reappeared under the new route once the replan closed the tour session, and
 * MapLibre fires every layer's click handler under the pointer — so the tap
 * also "opened" the saved tour, wiping the replan and its skip reasons.
 *
 * Builds its own saved tour from a synthetic fixture shaped like the reported
 * one. Set `E2E_REPRO_TOUR_ID` to replay an existing saved tour instead (e.g.
 * the reporter's tour copied into the dev DB). Runs against the dev stack with
 * the dev-login bypass + `VITE_E2E=1` (needs OSRM covering the Netherlands).
 */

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

/** Upload the fixture, plan its five caches with no time limit, save it. */
async function createFixtureTour(page: Page): Promise<string> {
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".dropzone__success")).toBeVisible({
    timeout: 15_000,
  });
  const list = await api<
    { id: number; code: string }[] | { caches: { id: number; code: string }[] }
  >(
    page,
    `/caches?lng=${FIXTURE_CENTER[0]}&lat=${FIXTURE_CENTER[1]}&radiusM=2000`,
  );
  const caches = Array.isArray(list) ? list : list.caches;
  const cacheIds = caches
    .filter((c) => FIXTURE_CODES.includes(c.code))
    .map((c) => c.id);
  expect(cacheIds).toHaveLength(FIXTURE_CODES.length);

  // A previous (aborted) run's tour would hide behind this one's footprint.
  const tours = await api<{ id: string; name: string }[]>(page, "/tours");
  for (const t of tours.filter((t) => t.name === TOUR_NAME))
    await api(page, `/tours/${t.id}`, { method: "DELETE" });

  const plan = await api<unknown>(page, "/tours/plan", {
    method: "POST",
    body: { cacheIds, timePerCacheMinutes: 3 },
  });
  const saved = await api<{ id: string }>(page, "/tours", {
    method: "POST",
    body: { name: TOUR_NAME, plan },
  });
  return saved.id;
}

/** Wait until the camera has stopped and stays put (no pending fly/fit). */
async function mapSettled(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const m = window.__gctp!.map;
          const at = () => `${m.getCenter().toArray().join()},${m.getZoom()}`;
          const before = at();
          await new Promise((r) => setTimeout(r, 400));
          return !m.isMoving() && at() === before;
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
}

interface DroppedCache {
  id: number;
  reason: string;
}

test("tapping a skipped cache after replanning an opened saved tour keeps the replan", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });

  const reproTourId = process.env.E2E_REPRO_TOUR_ID || undefined;
  const tourId = reproTourId ?? (await createFixtureTour(page));
  const detail = await api<{
    plan: {
      orderedCacheIds: number[];
      caches: { id: number; location: { coordinates: [number, number] } }[];
    };
  }>(page, `/tours/${tourId}`);
  const coordOf = new Map(
    detail.plan.caches.map((c) => [c.id, c.location.coordinates] as const),
  );
  const [lng, lat] = coordOf.get(detail.plan.orderedCacheIds[0]!)!;

  // A time limit too tight for the whole tour (25 min, no buffer); saved tours
  // drawn as footprints; the map framed on the tour.
  await page.evaluate(
    ({ lng, lat }) => {
      // Planner settings = profile copy + quick tweaks (ADR-0046), written by
      // the app on its first load: tighten the time (a quick tweak), drop the
      // buffer (profile), show saved tours (display), frame centre + radius.
      const raw = localStorage.getItem("gctp:planner-settings");
      if (!raw) throw new Error("planner settings not stored yet");
      const st = JSON.parse(raw);
      st.center = [lng, lat];
      st.tweaks = { ...st.tweaks, durationMinutes: 25, radiusM: 1500 };
      st.profile.budget.bufferMinutes = 0;
      st.display.showSavedTours = true;
      localStorage.setItem("gctp:planner-settings", JSON.stringify(st));
      localStorage.setItem(
        "gctp:viewport",
        JSON.stringify({ center: [lng, lat], zoom: 15 }),
      );
      localStorage.removeItem("gctp:opened-tour-id");
      // Off the Find step: there the search circle follows the camera, and the
      // camera move that frames a just-opened tour can race the step switch,
      // move the search centre and close the tour again (suspected, separate).
      localStorage.setItem("gctp:ui:active-step", JSON.stringify("clusters"));
    },
    { lng, lat },
  );
  await page.reload();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });

  // Open the tour by tapping its footprint where no marker sits. (Opening from
  // My tours remounts the planner, and under dev StrictMode the search-change
  // effect closes a just-opened tour — a dev-only quirk, not this bug.)
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            window
              .__gctp!.map.queryRenderedFeatures({
                layers: ["gctp-saved-tours-hit"],
              })
              .some((f) => f.properties?.id === id),
          tourId,
        ),
      { timeout: 20_000 },
    )
    .toBe(true);
  await mapSettled(page);
  const footprintTap = await page.evaluate((id) => {
    const m = window.__gctp!.map;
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
        const p = m.project([
          (c[i]![0]! + c[i + 1]![0]!) / 2,
          (c[i]![1]! + c[i + 1]![1]!) / 2,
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
    return null;
  }, tourId);
  expect(footprintTap, "a footprint point clear of markers").not.toBeNull();
  await page.mouse.click(footprintTap!.x, footprintTap!.y);

  const replan = page.getByRole("button", { name: "Replan" }).first();
  await expect(replan).toBeVisible({ timeout: 15_000 });
  const stats = page.locator(".tour-peek__stats").first();
  await expect(stats).toContainText(
    `${detail.plan.orderedCacheIds.length} caches`,
  );

  // Replan under the time limit: some caches are skipped.
  const planResponse = page.waitForResponse(
    (r) => r.url().endsWith("/tours/plan") && r.request().method() === "POST",
  );
  await replan.click();
  const replanned = (await (await planResponse).json()) as {
    orderedCacheIds: number[];
    droppedCaches: DroppedCache[];
  };
  // `time` once time-budget cuts are tagged as such; `budget` before that.
  const skipped = replanned.droppedCaches.filter(
    (d) => (d.reason === "time" || d.reason === "budget") && coordOf.has(d.id),
  );
  expect(skipped.length, "the time limit must skip a cache").toBeGreaterThan(0);
  const replannedStats = `${replanned.orderedCacheIds.length} caches`;
  await expect(stats).toContainText(replannedStats, { timeout: 15_000 });

  // Frame a skipped cache so the saved tour's route runs under its marker —
  // where the stale footprint used to sit — and no other cache shares the tap
  // point (the dev DB may hold real caches next to the fixture's).
  const footprint = (
    await api<{ id: string; geometry: { coordinates: [number, number][] } }[]>(
      page,
      "/tours/footprints",
    )
  ).find((f) => f.id === tourId)!.geometry.coordinates;
  await mapSettled(page); // the replan refits the camera — let that finish
  let tap: { x: number; y: number; zoom: number } | null = null;
  for (const drop of skipped) {
    tap = await page.evaluate(
      ({ id, cache, line }) => {
        const m = window.__gctp!.map;
        const distToLine = () => {
          const p = m.project(cache);
          let best = Infinity;
          for (let i = 0; i + 1 < line.length; i++) {
            const a = m.project(line[i]!);
            const b = m.project(line[i + 1]!);
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const t = Math.max(
              0,
              Math.min(
                1,
                ((p.x - a.x) * dx + (p.y - a.y) * dy) /
                  (dx * dx + dy * dy || 1),
              ),
            );
            best = Math.min(
              best,
              Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y),
            );
          }
          return best;
        };
        for (let zoom = 18; zoom >= 12; zoom -= 0.25) {
          m.jumpTo({ center: cache, zoom });
          m.redraw(); // query the frame at THIS camera, not the last painted one
          const p = m.project(cache);
          const ids = m
            .queryRenderedFeatures([p.x, p.y], { layers: ["gctp-caches-hit"] })
            .map((f) => Number(f.properties?.id));
          if (
            distToLine() <= 5 &&
            ids.length > 0 &&
            ids.every((x) => x === id)
          ) {
            const rect = m.getCanvas().getBoundingClientRect();
            return { x: rect.left + p.x, y: rect.top + p.y, zoom };
          }
        }
        return null;
      },
      { id: drop.id, cache: coordOf.get(drop.id)!, line: footprint },
    );
    if (tap) break;
  }
  expect(
    tap,
    "a skipped cache with the saved route under it and no other cache on top",
  ).not.toBeNull();
  await mapSettled(page);
  await page.mouse.click(tap!.x, tap!.y);

  // The popup explains the skip, and the replanned tour stays on screen —
  // no flip back to the stored tour.
  await expect(page.locator(".cache-popup__drop-reason")).toContainText(
    /^Skipped to (fit your time available|stay within your distance budget)/,
  );
  await page.waitForTimeout(1500);
  await expect(stats).toContainText(replannedStats);
  expect(
    await page.evaluate(() => localStorage.getItem("gctp:opened-tour-id")),
  ).toBe("null");

  if (!reproTourId) await api(page, `/tours/${tourId}`, { method: "DELETE" });
});
