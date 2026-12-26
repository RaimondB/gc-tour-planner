// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { randomBytes } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./account.js";

/** People asking, summed over all demand cells (the public map's numbers). */
async function demandTotal(request: APIRequestContext): Promise<number> {
  const res = await request.get("/api/coverage");
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { demand: { count: number }[] };
  return body.demand.reduce((n, d) => n + d.count, 0);
}

/**
 * The public coverage map and region requests (FR-R1–R3, ADR-0054): the map
 * with OSM attribution on the landing page, a circle placed by tapping, the
 * request with email + consent, the demand it adds, and the withdraw link
 * that removes it again. Independent of which regions a deployment covers.
 */
test("ask for a region on the landing page, then withdraw it", async ({
  page,
  request,
}) => {
  // Limited to a few per hour per address: this request gets one of its own.
  await page.route("**/api/region-requests", (route) =>
    route.continue({
      headers: {
        ...route.request().headers(),
        "CF-Connecting-IP": `e2e-${randomBytes(8).toString("hex")}`,
      },
    }),
  );
  const before = await demandTotal(request);

  await page.goto("/welcome#coverage");
  const section = page.locator("section#coverage");
  await expect(
    section.getByRole("heading", { name: "Where it works today" }),
  ).toBeVisible();
  const map = section.getByTestId("coverage-map");
  await expect(map.locator("canvas")).toBeVisible();
  await expect(map.getByText("OpenStreetMap")).toBeVisible();

  const form = section.locator("form.region-request");
  const submit = form.getByRole("button", { name: "Ask for this region" });
  await expect(submit).toBeDisabled(); // no circle yet

  // Taps count once the map has loaded and has framed the covered regions.
  await page.waitForFunction(
    () => {
      const m = (
        window as unknown as {
          __gctp?: { map?: { isStyleLoaded(): boolean; isMoving(): boolean } };
        }
      ).__gctp?.map;
      return Boolean(m?.isStyleLoaded() && !m.isMoving());
    },
    null,
    { timeout: 20_000 },
  );
  await expect(section.locator(".coverage-map__legend")).toBeVisible();
  // Top-left of the map: open sea on any deployment's starting view.
  await map.locator("canvas").click({ position: { x: 40, y: 40 } });
  await expect(
    form.getByText("Move the circle by tapping elsewhere"),
  ).toBeVisible();
  await form.getByLabel(/Size:/).fill("20");
  await expect(form.getByText("Size: 20 km across")).toBeVisible();
  await form.getByLabel("Your email").fill(`e2e-${Date.now()}@example.org`);
  await expect(submit).toBeDisabled(); // consent not given
  await form.getByRole("checkbox").check();
  await submit.click();

  const done = section.locator(".region-request--done");
  await expect(done).toContainText("your request is in");
  const link = await done
    .getByLabel("Link to withdraw your request")
    .inputValue();
  expect(link).toMatch(/\/region-requests\/withdraw\/[\w-]{43}$/);
  expect(await demandTotal(request)).toBeGreaterThan(before);

  // The link withdraws it, after a confirming tap.
  await page.goto(new URL(link).pathname);
  await page.getByRole("button", { name: "Withdraw my request" }).click();
  await expect(page.getByRole("status")).toContainText("withdrawn");
  expect(await demandTotal(request)).toBe(before);
});
