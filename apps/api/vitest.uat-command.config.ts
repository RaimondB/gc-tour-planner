// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { defineConfig } from "vitest/config";

// `test:uat-command`: the slow test of `pnpm uat`, on its own because only few
// changes need it (docs/sdlc/testing.md). It starts its own stack, not the
// database of the integration tests.
export default defineConfig({
  test: {
    include: ["test/uat-command/**/*.spec.ts"],
    globalSetup: "test/uat-command/interrupt.ts",
    environment: "node",
    globals: false,
    pool: "forks",
  },
});
