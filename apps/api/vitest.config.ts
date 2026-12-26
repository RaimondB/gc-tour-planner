// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.{spec,test}.ts", "test/**/*.{spec,test}.ts"],
    // These have a config of their own: vitest.integration.config.ts and
    // vitest.uat-command.config.ts.
    exclude: [
      ...configDefaults.exclude,
      "test/integration/**",
      "test/uat-command/**",
    ],
    environment: "node",
    globals: false,
    pool: "forks",
    // The tests of the repo's scripts start real processes: slow on a busy machine.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
