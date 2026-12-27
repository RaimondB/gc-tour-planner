// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { store, stored as storedItem } from "./stored-settings.js";

/**
 * Planner settings split (ADR-0046). Regression for the reported accident —
 * scrolling the planner panels changed clustering/routing settings (sliders
 * in scrolling panels) — and for a landuse filter hiding caches unseen. Runs
 * against the dev stack with `VITE_E2E=1`.
 */

async function stored(page: Page): Promise<string> {
  return (await storedItem(page, "planner-settings")) ?? "";
}

async function openStep(
  page: Page,
  step: "caches" | "clusters" | "tour",
): Promise<void> {
  await page.goto("/");
  await store(page, { "ui:active-step": `"${step}"` });
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Profile and tour settings" }),
  ).toBeVisible({ timeout: 15_000 });
}

const bar = (page: Page) =>
  page.getByRole("region", { name: "Profile and tour settings" });

test("scrolling the planner never changes a setting — it has no scroll-sensitive controls", async ({
  page,
}) => {
  for (const step of ["caches", "clusters", "tour"] as const) {
    await openStep(page, step);
    const body = page.locator(".command-panel__body");
    expect(
      await body
        .locator('input[type="range"], input[type="number"], select')
        .count(),
      `${step} step`,
    ).toBe(0);
    const before = await stored(page);
    const box = (await body.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, i % 2 ? -400 : 400);
    await page.waitForTimeout(300);
    expect(await stored(page), `${step} step after scrolling`).toBe(before);
  }
});

test("a quick tweak is remembered, marked, and reset to the profile", async ({
  page,
}) => {
  await openStep(page, "clusters");
  const distance = bar(page).getByRole("group", { name: "Distance" });
  const before = await distance.locator("output").textContent();

  await bar(page).getByRole("button", { name: "More distance" }).click();
  const tweaked = await distance.locator("output").textContent();
  expect(tweaked).not.toBe(before);
  await page.reload();
  await expect(
    bar(page).getByRole("group", { name: "Distance" }).locator("output"),
  ).toHaveText(tweaked!);
  await expect(bar(page).getByLabel("changed")).toHaveCount(1);

  await bar(page).getByRole("button", { name: "Reset to profile" }).click();
  await expect(
    bar(page).getByRole("group", { name: "Distance" }).locator("output"),
  ).toHaveText(before!);
  await expect(bar(page).getByLabel("changed")).toHaveCount(0);
});

test("the + button stays under the finger while the time changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await openStep(page, "clusters");
  const planner = JSON.parse(await stored(page));
  const time = bar(page).getByRole("group", { name: "Time" });
  const more = time.getByRole("button", { name: "More time" });
  const left: Record<string, number> = {};
  // The shortest text, a longer one and the longest.
  for (const [minutes, text] of [
    [60, "1 h"],
    [75, "1 h 15 min"],
    [705, "11 h 45 min"],
  ] as const) {
    planner.tweaks = { durationMinutes: minutes };
    await store(page, { "planner-settings": planner });
    await page.reload();
    await expect(time.locator("output")).toHaveText(text);
    left[text] = await more.evaluate((b) => b.getBoundingClientRect().left);
  }
  expect(left).toEqual({
    "1 h": left["1 h"],
    "1 h 15 min": left["1 h"],
    "11 h 45 min": left["1 h"],
  });
});

test("picking a profile starts from its defaults", async ({ page }) => {
  await openStep(page, "clusters");
  await bar(page).getByRole("button", { name: "More distance" }).click();
  await bar(page).locator('[aria-haspopup="listbox"]').click();
  await page.getByRole("option", { name: "Quick traditionals" }).click();
  await expect(
    bar(page).getByRole("group", { name: "Distance" }).locator("output"),
  ).toHaveText("5 km");
  await expect(
    bar(page).getByRole("group", { name: "Time" }).locator("output"),
  ).toHaveText("1 h");
  await expect(bar(page).getByLabel("changed")).toHaveCount(0);
  await expect(
    bar(page).getByRole("button", { name: /Filters:/ }),
  ).toContainText("Traditional");
});

test("an active landuse filter is always visible in the bar", async ({
  page,
}) => {
  await openStep(page, "caches");
  const st = JSON.parse(await stored(page));
  st.profile.filters.contexts = ["water"];
  await store(page, { "planner-settings": st });
  await page.reload();
  await expect(
    bar(page).getByRole("button", { name: /Filters:/ }),
  ).toContainText("Landuse: water");
});

test("the profile panel edits a draft: Cancel discards, nothing applies before saving", async ({
  page,
}) => {
  await openStep(page, "caches");
  const before = await stored(page);
  await bar(page)
    .getByRole("button", { name: /Edit profile/ })
    .click();
  const panel = page.getByRole("dialog");
  await panel.getByRole("button", { name: "Advanced settings" }).click();
  await panel
    .getByRole("slider", { name: /Min caches per cluster/ })
    .press("Home");
  expect(await stored(page), "nothing applies while editing").toBe(before);
  page.once("dialog", (d) => void d.accept()); // "Discard your changes…?"
  await panel.getByRole("button", { name: "Cancel" }).click();
  await expect(panel).toHaveCount(0);
  expect(await stored(page)).toBe(before);
});

/** Screen position (page coordinates) of the radius handle. */
async function handleAt(page: Page): Promise<{ x: number; y: number }> {
  const p = await page.evaluate(async () => {
    const map = (window as any).__gctp.map;
    const data = await map.getSource("gctp-radius-handle").getData();
    const pt = map.project(data.features[0].geometry.coordinates);
    return { x: pt.x, y: pt.y };
  });
  const box = (await page.locator(".maplibregl-canvas").boundingBox())!;
  return { x: box.x + p.x, y: box.y + p.y };
}

const mapCentre = (page: Page) =>
  page.evaluate(() => {
    const c = (window as any).__gctp.map.getCenter();
    return [c.lng, c.lat] as [number, number];
  });

test("dragging the radius handle resizes the search circle — and only the handle does", async ({
  page,
}) => {
  await openStep(page, "caches");
  await page.waitForFunction(() =>
    (window as any).__gctp?.map?.getLayer("gctp-radius-handle-hit"),
  );
  await page.waitForTimeout(800);
  const centre = await mapCentre(page);
  const radiusBefore =
    JSON.parse(await stored(page)).tweaks.radiusM ??
    JSON.parse(await stored(page)).profile.search.radiusM;

  const h = await handleAt(page);
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x + 60, h.y, { steps: 6 });
  await page.mouse.move(h.x + 120, h.y, { steps: 6 });
  await page.mouse.up();

  await expect
    .poll(async () => JSON.parse(await stored(page)).tweaks.radiusM ?? 0)
    .toBeGreaterThan(radiusBefore);
  await expect(bar(page).getByLabel("changed")).toHaveCount(1);
  const after = await mapCentre(page);
  expect(Math.abs(after[0] - centre[0])).toBeLessThan(1e-6);
  expect(Math.abs(after[1] - centre[1])).toBeLessThan(1e-6);

  // Reset to profile puts the profile's radius back.
  await bar(page).getByRole("button", { name: "Reset to profile" }).click();
  await expect
    .poll(
      async () =>
        JSON.parse(await stored(page)).tweaks.radiusM ??
        JSON.parse(await stored(page)).profile.search.radiusM,
    )
    .toBe(radiusBefore);

  // A drag that starts elsewhere pans the map; the radius stays.
  const box = (await page.locator(".maplibregl-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.7);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.6, {
    steps: 6,
  });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const state = JSON.parse(await stored(page));
  expect(state.tweaks.radiusM ?? state.profile.search.radiusM).toBe(
    radiusBefore,
  );
});
