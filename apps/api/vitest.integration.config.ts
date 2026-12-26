// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { defineConfig } from "vitest/config";

// Not merged with vitest.config.ts: mergeConfig joins the include lists, and
// this run would then also contain the unit tests.
export default defineConfig({
  test: {
    include: ["test/integration/**/*.{spec,test}.ts"],
    globalSetup: "test/integration/global-setup.ts",
    environment: "node",
    globals: false,
    pool: "forks",
    // The tests within a file run in another order every time, so that none can
    // rely on what an earlier one left behind. The run prints its seed; repeat
    // an order with `--sequence.seed=<seed>`.
    sequence: { shuffle: { files: false, tests: true } },
    // Containers can be slow to start.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
