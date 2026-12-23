// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { importFiles } from "./import-files.js";

/**
 * Regression (cognitive walkthrough, 2026-12-23):
 *  - the cluster card's details button was a "ⓘ" glyph that rendered as an
 *    empty box where the font lacks it;
 *  - "Add nearby Adventure Labs", "Edit this cluster by hand" and "Import a
 *    walk" rendered as bare browser buttons (`.secondary` had no style);
 *  - a planned tour showed two orange primaries (Replan and Save tour), so the
 *    next step was unclear. Save is the one primary; Replan only takes the lead
 *    once settings changed.
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "smoke-pq.gpx");

/** Styled like the app's buttons, not the browser default. */
async function expectStyled(button: Locator): Promise<void> {
  const style = await button.evaluate((el) => {
    const s = getComputedStyle(el);
    return { cursor: s.cursor, radius: s.borderTopLeftRadius };
  });
  expect(style.cursor).toBe("pointer");
  expect(style.radius).not.toBe("0px");
}

test("cluster and tour controls: icon, styled secondaries, one primary", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await importFiles(page, FIXTURE);

  await page.getByRole("button", { name: /Pick a cluster/ }).click();
  const sidebar = page.locator(".command-panel__body");
  // The fixture's 3 caches only cluster with the minimum cluster size.
  await sidebar.getByRole("button", { name: /Edit profile/ }).click();
  const panel = page.getByRole("dialog");
  await panel.getByRole("button", { name: "Advanced settings" }).click();
  await panel
    .getByRole("slider", { name: /Min caches per cluster/ })
    .press("Home");
  // A pace far from the routing engine's own, so times derived from either
  // differ.
  await panel.getByRole("slider", { name: /Avg walking speed/ }).press("Home");
  await panel.getByRole("button", { name: "Use without saving" }).click();
  await sidebar.getByRole("button", { name: "Discover clusters" }).click();

  const card = page.locator(".cluster-card").first();
  await expect(card).toBeVisible({ timeout: 30_000 });

  // An icon, not a font glyph.
  const info = card.getByRole("button", { name: "Cluster details" });
  await expect(info.locator("svg")).toHaveCount(1);
  await expect(info).toHaveText("");

  await card.locator(".cluster-card__main").click();
  await expectStyled(
    page.getByRole("button", { name: "Add nearby Adventure Labs" }),
  );
  await expectStyled(
    page.getByRole("button", { name: "Edit this cluster by hand" }),
  );

  await page.getByRole("button", { name: /Plan cluster #/ }).click();
  await expect(page.getByRole("heading", { name: "Planned loop" })).toBeVisible(
    { timeout: 60_000 },
  );

  const peek = page.locator(".command-panel__peek");
  const primaries = peek.locator("button.primary");
  await expect(primaries).toHaveCount(1);
  await expect(primaries).toHaveText(/Save tour/);
  await expectStyled(peek.getByRole("button", { name: "Replan" }));

  // The peek's time is the summary's total (walking at your pace + visits).
  const total = await page
    .locator(".plan-headline > div", {
      has: page.locator(".unit", { hasText: /^total$/ }),
    })
    .locator(".num")
    .innerText();
  await expect(peek.locator(".tour-peek__stats")).toContainText(
    new RegExp(`·\\s*${total}\\s*·`),
  );

  await page.goto("/tours");
  await expectStyled(
    page.getByRole("button", { name: "Import a walk", exact: true }),
  );
});
