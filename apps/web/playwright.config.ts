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
  // Serial: every spec drives the SAME backend DB (upload the fixture, discover
  // clusters). Running them in parallel races on that shared state (e.g. an
  // upload from one spec flips another's dropzone to "Already uploaded"
  // mid-assertion). The whole map suite runs in ~10s serially anyway.
  fullyParallel: false,
  workers: 1,
  // CI: one retry (the trace captures it) and an HTML report for the artifact.
  retries: process.env.CI ? 1 : 0,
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
