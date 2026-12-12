// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test, type Page } from "@playwright/test";

/**
 * Planner settings split (ADR-0046). Regression for the reported accident —
 * scrolling the planner panels changed clustering/routing settings (sliders
 * in scrolling panels) — and for a landuse filter hiding caches unseen. Runs
 * against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

async function stored(page: Page): Promise<string> {
  return page.evaluate(
    () => localStorage.getItem("gctp:planner-settings") ?? "",
  );
}

async function openStep(
  page: Page,
  step: "caches" | "clusters" | "tour",
): Promise<void> {
  await page.goto("/");
  await page.evaluate(
    (s) => localStorage.setItem("gctp:ui:active-step", JSON.stringify(s)),
    step,
  );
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

test("a quick tweak is remembered, marked, undoable, and reset to the profile", async ({
  page,
}) => {
  await openStep(page, "clusters");
  const distance = bar(page).getByRole("group", { name: "Distance" });
  const before = await distance.locator("output").textContent();

  await bar(page).getByRole("button", { name: "More distance" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Distance:" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(distance.locator("output")).toHaveText(before!);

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
  await page.evaluate(() => {
    const st = JSON.parse(localStorage.getItem("gctp:planner-settings")!);
    st.profile.filters.contexts = ["water"];
    localStorage.setItem("gctp:planner-settings", JSON.stringify(st));
  });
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
