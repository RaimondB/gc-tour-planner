// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CachesSummaryResponse } from "@gctp/shared/caches";
import { openYourCaches } from "./import-files.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "smoke-pq.gpx");

/**
 * Upload smoke for the Nest 11 / Express 5 / multer 2 migration (ADR-0017).
 *
 * The GPX upload is our only multipart route, so it is the one surface that
 * exercises multer 2 end-to-end: browser multipart POST → Express 5 router →
 * `FileInterceptor` (multer 2) buffer → `GpxService.ingest` → DB upsert →
 * `/caches` round-trip → UI. If the framework major broke the file path, this
 * is where it shows. Runs against the dev stack (`pnpm dev`, ports 15432/16379);
 * point it elsewhere with `E2E_BASE_URL`.
 */
test("GPX upload ingests caches and unlocks the Pick-a-cluster step", async ({
  page,
}) => {
  // A dev database that has run the suite before already holds the fixture
  // caches. Show an empty area until the upload, so the step starts gated.
  const caches = "**/api/caches?*";
  const empty: CachesSummaryResponse = { caches: [], clustersHint: [] };
  await page.route(caches, (r) => r.fulfill({ json: empty }));
  await page.goto("/");

  // The "Find caches" step is active on load and renders the upload dropzone,
  // which wraps a hidden <input type=file>. Drive it directly (no real DnD).
  await expect(
    page.getByRole("heading", { name: "gc-tour-planner" }),
  ).toBeVisible();
  const clustersChip = page.getByRole("button", { name: /Pick a cluster/ });
  await expect(clustersChip).toBeDisabled(); // no caches yet → step is gated

  const panel = await openYourCaches(page);
  await expect(clustersChip).toBeDisabled(); // …also once the caches are loaded
  await page.unroute(caches);
  await panel.locator('input[type="file"]').setInputFiles(FIXTURE);

  // The dropzone swaps to a success summary with the FR-I11 stats. Our fixture
  // has three traditional caches. Assert the total only — re-running the smoke
  // against a warm dev DB upserts the same GC codes, so "new" vs "updated"
  // flips between runs while the total stays 3.
  const summary = page.locator(".dropzone__success");
  await expect(summary).toBeVisible({ timeout: 15_000 });
  // A warm dev DB short-circuits an IDENTICAL re-upload by file hash ("Already
  // uploaded") rather than re-ingesting — force it so we exercise the ingest
  // count this smoke is about.
  if (await summary.getByText(/Already uploaded/).count()) {
    await summary.getByRole("button", { name: "Upload anyway" }).click();
  }
  await expect(summary).toContainText("3 caches", { timeout: 15_000 });

  // The uploaded caches round-trip through the /caches query and flip the
  // Pick-a-cluster journey step enabled — the "flow unlocks" gate for this smoke.
  await expect(clustersChip).toBeEnabled({ timeout: 15_000 });
});
