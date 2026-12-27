// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { importBeforeOpening } from "./import-files.js";
import { apiOutsidePage } from "./saved-tours.js";
import { store, storeBeforeOpening } from "./stored-settings.js";
import { auditScreen } from "./ux-audit.js";

/**
 * A cluster of 64 caches can be planned (FR-T3.1): the app says that a tour
 * holds up to 50, the others are marked with the reason, and the same 50 are
 * chosen again for the saved tour. Reported as "cluster of more than 50 caches
 * can be found, but won't be planned".
 *
 * Runs against the dev stack with `VITE_E2E=1`.
 */

const CENTER: [number, number] = [5.1214, 52.0907];
const TOUR_NAME = "E2E large cluster";
const NOTE =
  "64 caches. A tour holds up to 50, so the ones nearest the centre are planned. Draw an area to choose yourself.";

/** An outline of `lng` by `lat` degrees around a point, as the app stores it. */
const outline = ([x, y]: [number, number], lng: number, lat: number) => [
  [x - lng, y - lat],
  [x + lng, y - lat],
  [x + lng, y + lat],
  [x - lng, y + lat],
];
/** Between two rows, west of the centre. */
const FAR_LAB: [number, number] = [CENTER[0] - 0.003, CENTER[1]];
/** Two Adventure Labs: one round the centre, one with a stage 5 km away. */
const LABS: Record<string, [number, number][]> = {
  "e2e-near-lab": [
    [CENTER[0], CENTER[1] + 0.0001],
    [CENTER[0] + 0.0012, CENTER[1]],
    [CENTER[0] - 0.0012, CENTER[1]],
    [CENTER[0], CENTER[1] + 0.0008],
    [CENTER[0], CENTER[1] - 0.0008],
  ],
  "e2e-far-lab": [
    FAR_LAB,
    [FAR_LAB[0] + 0.0004, FAR_LAB[1]],
    [FAR_LAB[0], FAR_LAB[1] + 0.045],
  ],
};

function labStages(): string {
  return Object.entries(LABS)
    .flatMap(([lab, stages], l) =>
      stages.map(
        ([lng, lat], i) => `
  <wpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}">
    <name>LCLRG${l + 1}${i + 1}</name>
    <url>https://labs.geocaching.com/goto/${lab}</url>
    <urlname>S${i + 1} Test lab ${l + 1}</urlname>
    <groundspeak:cache id="${7101 + l * 10 + i}" available="True" archived="False">
      <groundspeak:name>Test lab ${l + 1} : S${i + 1} Stage ${i + 1}</groundspeak:name>
      <groundspeak:type>Lab Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`,
      ),
    )
    .join("");
}

/** Eight rows of eight, about 85 m apart, and `more`. */
function gpx(more = ""): string {
  const wpts = Array.from({ length: 64 }, (_, i) => {
    const lng = CENTER[0] + ((i % 8) - 3.5) * 0.00125;
    const lat = CENTER[1] + (Math.floor(i / 8) - 3.5) * 0.00077;
    return `
  <wpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}">
    <name>GCLRG${String(i + 1).padStart(2, "0")}</name>
    <groundspeak:cache id="${7001 + i}" available="True" archived="False">
      <groundspeak:name>Large cluster ${i + 1}</groundspeak:name>
      <groundspeak:type>Traditional Cache</groundspeak:type>
    </groundspeak:cache>
  </wpt>`;
  });
  return `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0"
     xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
  <name>GCTP large cluster</name>
  <time>${new Date().toISOString()}</time>${wpts.join("")}${more}
</gpx>`;
}

/** Phone only: bring the sheet to a height where `snap` shows. */
async function snapTo(page: Page, snap: "peek" | "full"): Promise<void> {
  const sheet = page.locator(".command-panel");
  if ((await sheet.getAttribute("data-snap")) === null) return; // desktop dock
  for (let i = 0; i < 4; i++) {
    if ((await sheet.getAttribute("data-snap")) === snap) return;
    await sheet.locator(".command-panel__grip-toggle").click();
    await page.waitForTimeout(250);
  }
  await expect(sheet).toHaveAttribute("data-snap", snap);
}

/** Click a button that plans. What was asked, and which caches were left out. */
async function planWith(
  page: Page,
  name: string,
): Promise<{ asked: number; leftOut: number[]; unreachable: number[] }> {
  const answer = page.waitForResponse(
    (r) => r.url().endsWith("/tours/plan") && r.request().method() === "POST",
  );
  await page
    .locator(".command-panel")
    .getByRole("button", { name, exact: true })
    .first()
    .click();
  const res = await answer;
  expect(res.status(), await res.text()).toBe(201);
  const input = res.request().postDataJSON() as { cacheIds: number[] };
  const plan = (await res.json()) as {
    droppedCaches: { id: number; reason: string }[];
  };
  const left = (reason: string) =>
    plan.droppedCaches
      .filter((d) => d.reason === reason)
      .map((d) => d.id)
      .sort((a, b) => a - b);
  return {
    asked: input.cacheIds.length,
    leftOut: left("candidate-cap"),
    unreachable: left("unreachable"),
  };
}

/** Bring a cache to the middle of the map and tap it. */
async function tapCache(page: Page, id: number): Promise<void> {
  const { caches } = await apiOutsidePage<{
    caches: { location: { coordinates: [number, number] } }[];
  }>(page, `/caches/by-ids?ids=${id}`);
  const at = caches[0]!.location.coordinates;
  // The map still moves to the new tour: wait until it stays where it is put.
  await expect
    .poll(
      () =>
        page.evaluate(
          async ({ at, id }) => {
            const map = window.__gctp!.map!;
            map.jumpTo({ center: at, zoom: 17 });
            await new Promise((r) => setTimeout(r, 500));
            const p = map.project(at);
            const c = map.getCenter();
            return (
              Math.hypot(c.lng - at[0], c.lat - at[1]) < 1e-5 &&
              map
                .queryRenderedFeatures([p.x, p.y], {
                  layers: ["gctp-caches-hit"],
                })
                .some((f) => Number(f.properties?.id) === id)
            );
          },
          { at, id },
        ),
      { timeout: 20_000 },
    )
    .toBe(true);
  const p = await page.evaluate((at) => {
    const map = window.__gctp!.map!;
    const box = map.getCanvas().getBoundingClientRect();
    const p = map.project(at);
    return { x: box.x + p.x, y: box.y + p.y };
  }, at);
  await page.mouse.click(p.x, p.y);
}

for (const device of [
  { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
  {
    name: "phone",
    use: {
      viewport: { width: 412, height: 915 },
      hasTouch: true,
      isMobile: true,
    },
  },
])
  test.describe(device.name, () => {
    test.use({ ...device.use, contextOptions: { reducedMotion: "reduce" } });

    test("a cluster of 64 caches gives a tour of up to 50", async ({
      page,
    }, testInfo) => {
      test.setTimeout(150_000);
      const file = testInfo.outputPath("large-cluster.gpx");
      writeFileSync(file, gpx());
      await importBeforeOpening(page, file);
      // The same screens whether this server gets Adventure Labs or not.
      await page.route("**/adventure-labs/coverage?*", (route) =>
        route.fulfill({
          json: {
            enabled: false,
            coveredFraction: 0,
            lastSyncedAt: null,
            windowDays: 14,
          },
        }),
      );
      await storeBeforeOpening(page, {
        "planner-settings": {
          version: 2,
          center: CENTER,
          // Room for all of them, so that only the number can leave caches out.
          profile: { budget: { distanceBudgetMeters: 25_000 } },
        },
        "ui:active-step": '"caches"',
      });
      await page.goto("/");
      const pickStep = page.getByRole("button", { name: /Pick a cluster/ });
      await expect(pickStep).toBeEnabled({ timeout: 15_000 });
      await pickStep.click();
      await page
        .locator(".command-panel")
        .getByRole("button", { name: "Discover clusters" })
        .first()
        .click();
      await expect(page.locator(".cluster-card").first()).toContainText("64", {
        timeout: 30_000,
      });

      // Before planning: what will happen, and what to do about it.
      const planButton = page.getByRole("button", {
        name: "Plan cluster #1 (up to 50 caches)",
      });
      await expect(planButton).toHaveAccessibleDescription(NOTE);
      await expect(page.getByText(NOTE)).toBeInViewport({ ratio: 1 });
      await expect(
        page.getByRole("button", { name: "Add Adventure Labs" }),
      ).toBeDisabled();
      await expect(
        page.getByText(
          "No room for Adventure Labs: a tour holds up to 50 caches.",
        ),
      ).toBeVisible();
      await auditScreen(page, "large-cluster-picked");

      const first = await planWith(page, "Plan cluster #1 (up to 50 caches)");
      expect(first.asked).toBe(64);
      expect(first.leftOut).toHaveLength(14);

      const leftOutText = page.getByText(
        "14 caches left out, because a tour holds up to 50. Select a gray marker for details.",
      );
      await expect(
        page.getByRole("heading", { name: "Planned loop" }),
      ).toBeAttached({ timeout: 30_000 });
      await snapTo(page, "full");
      await leftOutText.scrollIntoViewIfNeeded();
      await expect(leftOutText).toBeInViewport();
      await auditScreen(page, "large-cluster-planned");

      await snapTo(page, "peek");
      await tapCache(page, first.leftOut[0]!);
      await expect(page.locator(".cache-popup__drop-reason")).toHaveText(
        "Skipped: a tour holds up to 50 caches.",
      );
      await page.screenshot({ path: testInfo.outputPath("left-out.png") });

      // Saved, opened again and planned again: the same caches.
      page.once("dialog", (d) => void d.accept(TOUR_NAME));
      await page
        .getByRole("button", { name: /Save tour/ })
        .first()
        .click();
      await page.waitForURL("**/tours", { timeout: 30_000 });
      await page.reload();
      await page
        .getByRole("listitem")
        .filter({ hasText: TOUR_NAME })
        .getByRole("button", { name: "Open" })
        .click();
      await expect(
        page.getByRole("button", { name: "Replan", exact: true }).first(),
      ).toBeEnabled({ timeout: 15_000 });
      expect(await planWith(page, "Replan")).toEqual(first);
      await expect(page.locator(".tour-peek__stats").first()).toBeVisible();
    });

    test("a drawn area shows what it left out, and why a lab can't be planned", async ({
      page,
    }, testInfo) => {
      test.setTimeout(150_000);
      const file = testInfo.outputPath("large-area.gpx");
      writeFileSync(file, gpx(labStages()));
      await importBeforeOpening(page, file);
      const settings = {
        version: 2,
        center: CENTER,
        profile: { budget: { distanceBudgetMeters: 25_000 } },
      };
      await page.goto("/");
      await store(page, {
        "planner-settings": settings,
        "drawn-area": outline(CENTER, 0.007, 0.005),
        "ui:active-step": '"clusters"',
      });
      await page.reload();
      const card = page.getByRole("region", { name: "Your area" });
      await expect(card).toContainText(
        "71 caches inside — planning the 50 nearest its centre. Draw a smaller area to choose.",
        { timeout: 20_000 },
      );

      // The lab round the centre whole, 45 caches, and nothing of the other lab.
      const first = await planWith(page, "Plan your area");
      expect(first.asked).toBe(71);
      expect(first.leftOut).toHaveLength(19);
      expect(first.unreachable).toHaveLength(2);
      await expect(
        page.getByRole("heading", { name: "Planned loop" }),
      ).toBeAttached({ timeout: 30_000 });
      await snapTo(page, "full");
      const leftOutText = page.getByText(
        "19 caches left out, because a tour holds up to 50. Select a gray marker for details.",
      );
      await leftOutText.scrollIntoViewIfNeeded();
      await expect(leftOutText).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath("area-planned.png") });

      await snapTo(page, "peek");
      await tapCache(page, first.unreachable[0]!);
      await expect(page.locator(".cache-popup__drop-reason")).toHaveText(
        "Skipped: not all stages of this Adventure Lab can be reached on foot.",
      );
      await page.screenshot({ path: testInfo.outputPath("lab-popup.png") });
      expect(await planWith(page, "Replan")).toEqual(first);

      // Only the two near stages of the other lab.
      await store(page, {
        "drawn-area": outline(
          [FAR_LAB[0] + 0.0002, FAR_LAB[1]],
          0.0004,
          0.0002,
        ),
        "ui:active-step": '"clusters"',
      });
      await page.reload();
      await expect(card).toContainText("2 caches", { timeout: 20_000 });
      await card.getByRole("button", { name: "Plan your area" }).click();
      await expect(card.getByRole("alert")).toHaveText(
        "Can't plan this: not all stages of its Adventure Lab can be reached on foot.",
        { timeout: 30_000 },
      );
      await page.screenshot({ path: testInfo.outputPath("refused.png") });

      // Labs may be split, in a strip with only the three stages of that lab:
      // the near ones are a tour, so the far one is left out like any cache.
      await store(page, {
        "planner-settings": {
          ...settings,
          profile: {
            ...settings.profile,
            search: { radiusM: 8_000 },
            adventures: { keepTogether: false },
          },
        },
        "drawn-area": outline(
          [FAR_LAB[0] + 0.0002, FAR_LAB[1] + 0.0225],
          0.00025,
          0.0227,
        ),
        "ui:active-step": '"clusters"',
      });
      await page.reload();
      await expect(card).toContainText("3 caches", { timeout: 20_000 });
      const split = await planWith(page, "Plan your area");
      expect(split.unreachable).toHaveLength(1);
      await expect(
        page.getByRole("heading", { name: "Planned loop" }),
      ).toBeAttached({ timeout: 30_000 });
      await snapTo(page, "peek");
      await tapCache(page, split.unreachable[0]!);
      await expect(page.locator(".cache-popup__drop-reason")).toContainText(
        "couldn't be linked to the rest",
      );
    });
  });
