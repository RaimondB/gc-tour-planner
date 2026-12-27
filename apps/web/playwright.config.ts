// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

/** This checkout's own dev stack; each git worktree has its own web port. */
function devStackUrl(): string {
  const script = fileURLToPath(
    new URL("../../scripts/dev-slot.sh", import.meta.url),
  );
  return execFileSync("bash", [script, "url"], { encoding: "utf8" }).trim();
}

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  // One at a time. Not for the data any more: each test has an account of its own
  // (e2e/account.ts). But every browser draws the map in software, which is heavy,
  // and whether tests keep their time limits side by side hasn't been measured.
  fullyParallel: false,
  workers: 1,
  // CI: one retry (the trace captures it, and it tells flaky from broken) and an
  // HTML report for the artifact. A test that passes only on the retry still
  // fails the run: a flaky test is a suspected bug (docs/sdlc/testing.md).
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never" }]]
    : [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? devStackUrl(),
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
