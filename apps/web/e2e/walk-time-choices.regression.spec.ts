// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test } from "./account.js";

/**
 * Regression: the chosen time for an ad-hoc walk was wider than the others, so
 * choosing "1 h 30 min" pushed "4 h" (or "3 h") to the next row and the form
 * below it jumped. Runs against the dev stack with `VITE_E2E=1`.
 */

test.use({
  permissions: ["geolocation"],
  geolocation: { longitude: 5.45, latitude: 52.24, accuracy: 5 },
});

for (const width of [360, 412]) {
  test(`choosing a time moves nothing in the walk form (${width} px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await page.evaluate(() =>
      localStorage.setItem("gctp:ui:sheet-snap", JSON.stringify("peek")),
    );
    await page.reload();
    await page.getByRole("button", { name: "Start an ad-hoc walk" }).click();
    const form = page.locator(".walk-start");
    // The profiles set the time that is chosen at first.
    await expect(form.locator("option").first()).toBeAttached();
    const times = form.getByRole("group", { name: "Walk duration" });

    const layout = () =>
      form.evaluate((f) => {
        const top = f.getBoundingClientRect().top;
        const below = f.querySelector("fieldset")!.getBoundingClientRect();
        return {
          times: [...f.querySelectorAll(".walk-chip")].map((b) => {
            const r = b.getBoundingClientRect();
            return `${b.textContent}: ${r.left},${r.top - top} ${r.width}x${r.height}`;
          }),
          formBelow: below.top - top,
        };
      });

    const names = await times.getByRole("button").allTextContents();
    expect(names).toHaveLength(6);
    const choose = async (name: string) => {
      const time = times.getByRole("button", { name, exact: true });
      await time.click();
      await expect(time).toHaveAttribute("aria-pressed", "true");
    };
    await choose(names[0]!);
    const first = await layout();
    for (const name of names.slice(1)) {
      await choose(name);
      expect(await layout(), `after choosing ${name}`).toEqual(first);
    }
  });
}
