// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { expect, test } from "./account.js";

/**
 * Google sign-in finishes in the browser that started it (FR-P4). Each test
 * opens the address where Google sends the browser back, without having started
 * a sign-in; the API's answer is real. The other cases are covered by
 * sign-in-requests.integration.spec.
 */
const RETURN = "/api/auth/google/callback?code=c&state=s";
const MESSAGE = "Google sign-in wasn't completed. Please try again.";

for (const [size, viewport] of [
  ["desktop", { width: 1280, height: 800 }],
  ["phone", { width: 412, height: 915 }],
  ["very small phone", { width: 320, height: 568 }],
] as const)
  test(`on a ${size}, the sign-in page says that it wasn't completed`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    // Signed out for the app; without a session the dev stack has its dev user.
    await page.route("**/api/auth/me", (r) =>
      r.fulfill({ status: 401, json: { message: "Unauthorized" } }),
    );
    await page.goto(RETURN);

    const message = page.getByRole("alert");
    await expect(message).toHaveText(MESSAGE);
    await expect(message).toBeInViewport({ ratio: 1 });
    await expect(page).toHaveURL(/\/login\?google=failed$/);

    // Sending the form replaces it.
    await page.getByLabel("Email").fill("nobody@example.test");
    await page.getByLabel("Password").fill("not-the-password-1");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(message).toHaveText("Invalid email or password.");
  });

test("someone who is signed in stays so and gets the map", async ({ page }) => {
  await page.goto(RETURN);
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText(MESSAGE)).toHaveCount(0);
});
