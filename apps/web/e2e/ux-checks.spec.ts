// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./account.js";
import { importFiles, openYourCaches } from "./import-files.js";
import {
  auditScreen,
  axeFindings,
  seenIssues,
  touchFindings,
} from "./ux-audit.js";
import { KNOWN_ISSUES } from "./ux-known-issues.js";
import { store } from "./stored-settings.js";

/**
 * Accessibility and touch-target checks, with a screenshot of every screen in
 * `apps/web/ux-screenshots/` (docs/sdlc/testing.md, "UX checks").
 *
 * Runs against the dev stack with the dev-login bypass + `VITE_E2E=1`.
 */

const FIXTURE = fileURLToPath(
  new URL("./fixtures/smoke-pq.gpx", import.meta.url),
);
const TOUR_NAME = "E2E ux checks";
const CENTER: [number, number] = [5.1214, 52.0907];
/** Open sea: never any caches. */
const EMPTY_CENTER: [number, number] = [3.5, 54.5];

type Step = "caches" | "clusters" | "tour";

/** Open the planner at a step; on a phone with the whole sheet up. */
async function openPlanner(
  page: Page,
  step: Step,
  center = CENTER,
): Promise<void> {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await store(page, {
    "planner-settings": { version: 2, center },
    "ui:active-step": `"${step}"`,
  });
  await page.reload();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    page.getByRole("region", { name: "Profile and tour settings" }),
  ).toBeAttached({ timeout: 15_000 });
  await snapTo(page, "full");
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

/** The signed-in user's tours, limited to this spec's own: the dev database may hold real ones. */
async function onlyFixtureTours(page: Page): Promise<void> {
  await page.route("**/api/tours", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const tours = (await res.json()) as { name: string }[];
    await route.fulfill({
      response: res,
      json: tours.filter((t) => t.name === TOUR_NAME),
    });
  });
}

/** Show what only an admin sees. Only the page's own answer changes, not the account. */
async function seeAsAdmin(page: Page): Promise<void> {
  await page.route("**/api/auth/me", async (route) => {
    const res = await route.fetch();
    const me = (await res.json()) as object;
    await route.fulfill({ response: res, json: { ...me, isAdmin: true } });
  });
}

// Guards the checks themselves: each kind of problem is really reported.
test("the checks catch a missing label, low contrast and a small button", async ({
  page,
}) => {
  await page.setContent(`<!doctype html><html lang="en"><title>t</title><main>
    <input id="unlabelled">
    <p id="faint" style="color:#999;background:#fff">Faint text</p>
    <button id="small" style="width:30px;height:30px">+</button>
    <button style="width:44px;height:44px">ok</button>
    <p>Text with <a href="#x">an inline link</a>.</p>
    <nav><a href="#1">menu one</a> <a href="#2">menu two</a></nav>
  </main></html>`);
  const { violations } = await axeFindings(page);
  const axe = violations.map((f) => `${f.rule} ${f.element}`);
  expect(axe).toContain("label main > input");
  expect(axe).toContain("color-contrast main > p");
  const touch = (await touchFindings(page)).map(
    (f) => `${f.name} ${f.size.join("×")}`,
  );
  expect(touch).toEqual([
    expect.stringMatching(/^ \d+×\d+$/), // the unlabelled field
    "+ 30×30",
    expect.stringMatching(/^menu one \d+×\d+$/),
    expect.stringMatching(/^menu two \d+×\d+$/),
  ]);
});

const DEVICES = [
  { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
  {
    name: "phone",
    use: {
      viewport: { width: 412, height: 915 },
      hasTouch: true,
      isMobile: true,
    },
  },
];

/** Device tests that passed in this worker; a failure starts a new worker. */
let passed = 0;

for (const device of DEVICES)
  test.describe(device.name, () => {
    // Half-finished transitions would be measured as low contrast.
    test.use({ ...device.use, contextOptions: { reducedMotion: "reduce" } });
    test.afterEach(() => {
      if (test.info().status === "passed") passed++;
    });

    test("public pages", async ({ page }) => {
      // Signed out: the dev-login bypass would skip the sign-in pages.
      await page.route("**/api/auth/me", (r) =>
        r.fulfill({ status: 401, json: { message: "Unauthorized" } }),
      );
      for (const [screen, path, heading] of [
        ["welcome", "/welcome", /./],
        ["login", "/login", /sign in|log in|welcome back/i],
        ["register", "/register", /account|register/i],
        ["privacy", "/privacy", /privacy/i],
        ["shared-tour-missing", "/shared/no-such-tour", null],
      ] as const) {
        await page.goto(path);
        if (heading)
          await expect(
            page.getByRole("heading", { name: heading }).first(),
          ).toBeVisible();
        else
          await expect(page.getByRole("alert")).toBeVisible({
            timeout: 20_000,
          });
        await auditScreen(page, screen);
      }
    });

    test("planning steps, panels and saved tours", async ({ page }) => {
      test.setTimeout(180_000);
      await onlyFixtureTours(page);
      await seeAsAdmin(page);
      await openPlanner(page, "caches");
      // Checked, or the screens below would silently miss the admin's button.
      if (device.name === "desktop") {
        await expect(page.locator(".app-header__tools")).toBeVisible();
      } else {
        await page.getByRole("button", { name: "Menu", exact: true }).click();
        await expect(
          page.getByRole("menuitem", { name: "Admin tools" }),
        ).toBeVisible();
        await auditScreen(page, "header-menu");
        await page
          .locator(".app-header__menu-backdrop")
          .click({ position: { x: 10, y: 10 } });
      }
      await importFiles(page, FIXTURE);
      await expect(
        page.getByRole("note", { name: "Data may be out of date" }),
      ).toBeAttached({ timeout: 15_000 });
      await snapTo(page, "full");
      await auditScreen(page, "find-caches");

      const caches = await openYourCaches(page);
      await expect(
        caches.getByRole("region", { name: "Caches" }),
      ).toBeVisible();
      await auditScreen(page, "your-caches");
      await page.keyboard.press("Escape");

      await openPlanner(page, "clusters");
      await expect(
        page.getByRole("heading", { name: "Find clusters" }),
      ).toBeAttached();
      await auditScreen(page, "pick-cluster");

      const body = page.locator(".command-panel__body");
      await body.getByRole("button", { name: /Edit profile/ }).click();
      const panel = page.getByRole("dialog").filter({ hasText: "Advanced" });
      await panel.getByRole("button", { name: "Advanced settings" }).click();
      await auditScreen(page, "profile-panel");
      // The fixture has three caches; the default minimum is eight.
      await panel
        .getByRole("slider", { name: /Min caches per cluster/ })
        .press("Home");
      await panel.getByRole("button", { name: "Use without saving" }).click();

      await snapTo(page, "peek");
      await page
        .locator(".command-panel")
        .getByRole("button", { name: "Discover clusters" })
        .first()
        .click();
      const card = page.locator(".cluster-card__main").first();
      await expect(card).toBeVisible({ timeout: 30_000 });
      await card.click();
      const plan = page.getByRole("button", { name: /Plan cluster #/ });
      await expect(plan).toBeVisible({ timeout: 10_000 });
      await auditScreen(page, "cluster-picked");

      await plan.click();
      await expect(
        page.getByRole("heading", { name: "Planned loop" }),
      ).toBeAttached({ timeout: 60_000 });
      await auditScreen(page, "planned-tour-peek");
      await snapTo(page, "full");
      await auditScreen(page, "planned-tour");

      await snapTo(page, "peek");
      page.once("dialog", (d) => void d.accept(TOUR_NAME));
      await page
        .getByRole("button", { name: /Save tour/ })
        .first()
        .click();
      await page.waitForURL("**/tours", { timeout: 30_000 });
      await expect(page.getByText(TOUR_NAME).first()).toBeVisible();
      await auditScreen(page, "my-tours");
    });

    test("empty, error and offline states", async ({ page }) => {
      test.setTimeout(90_000);
      await seeAsAdmin(page);
      await openPlanner(page, "caches", EMPTY_CENTER);
      await expect(
        page.locator(".command-panel").getByText("No caches here yet").first(),
      ).toBeInViewport({ timeout: 15_000 });
      await auditScreen(page, "find-caches-empty");

      // The message after the first Google sign-in to an existing account.
      await page.goto("/?google_linked=1");
      await expect(page.locator(".google-linked-notice")).toBeInViewport({
        ratio: 1,
        timeout: 15_000,
      });
      await auditScreen(page, "google-linked");

      await page.route("**/api/tours", (r) => r.fulfill({ json: [] }));
      await page.goto("/tours");
      await expect(page.getByText("No saved tours yet.")).toBeVisible();
      await auditScreen(page, "my-tours-empty");

      await page.unroute("**/api/tours");
      await page.route("**/api/tours", (r) =>
        r.fulfill({ status: 500, json: { message: "boom" } }),
      );
      await page.goto("/tours");
      await expect(page.getByRole("alert")).toBeVisible({ timeout: 30_000 });
      await auditScreen(page, "my-tours-error");

      // Only the banner: working offline needs a production build (ADR-0029).
      await page.unroute("**/api/tours");
      await onlyFixtureTours(page);
      await page.route("**/api/health", (r) => r.abort());
      await openPlanner(page, "clusters");
      // StrictMode drops the first probe in a dev build; ask for another.
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(page.locator(".offline-banner")).toBeVisible({
        timeout: 15_000,
      });
      await snapTo(page, "peek"); // the full sheet covers the banner
      await expect(page.locator(".offline-banner")).toBeInViewport();
      await auditScreen(page, "planner-offline-peek");
      await snapTo(page, "full");
      await auditScreen(page, "planner-offline");
    });
  });

test("every known issue still exists", () => {
  test.skip(
    passed < DEVICES.length * 3,
    "needs all the checks above to pass in the same run",
  );
  expect(
    KNOWN_ISSUES.filter((k) => !k.sometimes && !seenIssues.has(k)).map(
      (k) => `${k.rule} ${k.element} ${k.names ?? ""}: fixed? Remove the entry`,
    ),
  ).toEqual([]);
});
