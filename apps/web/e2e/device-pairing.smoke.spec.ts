// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./account.js";

/**
 * Garmin companion pairing (FR-D1/FR-D2, ADR-0043) across its interfaces: the
 * device side through the pre-auth pairing API and the bearer device API (as
 * the watch app calls them), the user side on the Account page. Runs against
 * the dev stack with `VITE_E2E=1`.
 */

async function poll(
  request: APIRequestContext,
  deviceCode: string,
): Promise<{ status: string; token?: string }> {
  const res = await request.post("/api/device/v1/token", {
    data: { deviceCode },
  });
  expect(res.status()).toBe(200);
  return res.json();
}

test("pair a device on the Account page, use the device API, revoke it", async ({
  page,
  request,
}) => {
  const deviceName = `E2E watch ${Date.now()}`;

  // Device: ask to pair, show the code.
  const pairRes = await request.post("/api/device/v1/pair", {
    data: { model: "e2e" },
  });
  expect(pairRes.status()).toBe(200);
  const pair = (await pairRes.json()) as {
    userCode: string;
    deviceCode: string;
  };
  expect(pair.userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
  expect((await poll(request, pair.deviceCode)).status).toBe("pending");

  // User: enter the code (typed loosely) and name the device.
  await page.goto("/account");
  const section = page.locator("section", { hasText: "Garmin devices" });
  // Device-code phishing: the form says to enter only a code from your own device.
  await expect(
    section.getByLabel("Code on the device"),
  ).toHaveAccessibleDescription(/never one someone sent you/i);
  await section
    .getByLabel("Code on the device")
    .fill(pair.userCode.toLowerCase());
  await section.getByLabel("Device name").fill(deviceName);
  await section.getByRole("button", { name: "Pair device" }).click();
  await expect(section.getByRole("status")).toContainText(
    `${deviceName} is paired`,
  );

  // Device: the next poll yields the token, once.
  const done = await poll(request, pair.deviceCode);
  expect(done.status).toBe("ok");
  const auth = { Authorization: `Bearer ${done.token}` };
  expect((await poll(request, pair.deviceCode)).status).toBe("expired");

  const tours = await request.get("/api/device/v1/tours", { headers: auth });
  expect(tours.status()).toBe(200);
  expect(await tours.json()).toMatchObject({ v: 1, t: expect.any(Array) });
  // Unknown tour (or no course service in this stack) → 404, never a 5xx.
  const fit = await request.get(
    "/api/device/v1/tours/00000000-0000-4000-8000-000000000000/course.fit",
    { headers: auth },
  );
  expect(fit.status()).toBe(404);
  // The cache file (FR-D2.6) is routed too: unknown tour → 404.
  const gpx = await request.get(
    "/api/device/v1/tours/00000000-0000-4000-8000-000000000000/caches.gpx",
    { headers: auth },
  );
  expect(gpx.status()).toBe(404);
  // And the places of the caches (FR-D2.7).
  const places = await request.get(
    "/api/device/v1/tours/00000000-0000-4000-8000-000000000000/places",
    { headers: auth },
  );
  expect(places.status()).toBe(404);
  expect((await request.get("/api/device/v1/tours")).status()).toBe(401);

  // User: the device is listed; revoking it cuts the device off.
  await page.reload();
  const row = section.getByRole("listitem").filter({ hasText: deviceName });
  await expect(row).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await row.getByRole("button", { name: "Revoke" }).click();
  await expect(row).toHaveCount(0);
  expect(
    (await request.get("/api/device/v1/tours", { headers: auth })).status(),
  ).toBe(401);
});
