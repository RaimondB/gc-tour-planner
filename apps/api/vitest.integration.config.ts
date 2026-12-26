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
    // Containers can be slow to start.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
