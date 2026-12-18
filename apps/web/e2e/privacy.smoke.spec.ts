// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

/**
 * Privacy controls (FR-P13–FR-P16, ADR-0045) across the web app and the API:
 * the public policy page, consent withdrawal on the Account page, the data
 * download, and the delete-account confirmation guard (the dev user itself is
 * not deleted — the integration spec covers the deletion).
 */
test("privacy policy, consents, download my data, delete-account guard", async ({
  page,
  request,
}) => {
  await page.goto("/privacy");
  await expect(
    page.getByRole("heading", { name: "Privacy policy" }),
  ).toBeVisible();
  await expect(
    page.getByText(/^Version \d{4}-\d{2}-\d{2}(\.\d+)?$/),
  ).toBeVisible();

  // Give the walks consent as the import flow will, then withdraw it on the Account page.
  const csrf = (await page.context().cookies()).find(
    (c) => c.name === "csrf",
  )?.value;
  const grant = await request.post("/api/privacy/consents/walks", {
    headers: csrf ? { "X-CSRF-Token": csrf } : {},
  });
  expect(grant.status()).toBe(201);

  await page.goto("/account");
  const section = page.locator("section", {
    has: page.getByRole("heading", { name: "Privacy" }),
  });
  const walks = section
    .getByRole("listitem")
    .filter({ hasText: "Storing your imported walks" });
  await expect(walks).toContainText("Given on");
  page.once("dialog", (d) => void d.accept());
  await walks.getByRole("button", { name: "Withdraw" }).click();
  await expect(walks).toContainText("Not given");

  // Download my data: one JSON file with the user's tables, no secrets.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    section.getByRole("link", { name: "Download my data" }).click(),
  ]);
  const file = JSON.parse(await readFile((await download.path())!, "utf8")) as {
    tables: Record<string, Record<string, unknown>[]>;
  };
  expect(file.tables.users).toHaveLength(1);
  expect(file.tables.users![0]).not.toHaveProperty("password_hash");
  expect(file.tables.user_consents!.length).toBeGreaterThan(0);

  // Delete account: guarded by the typed email; a wrong one is refused, nothing deleted.
  await section.getByRole("button", { name: "Delete my account…" }).click();
  const confirm = section.getByRole("button", {
    name: "Delete my account permanently",
  });
  await expect(confirm).toBeDisabled();
  await section
    .getByLabel("Type your account email to confirm")
    .fill("not-me@example.org");
  await confirm.click();
  await expect(section.getByRole("alert")).toContainText("doesn't match");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Account", exact: true }),
  ).toBeVisible();
});
