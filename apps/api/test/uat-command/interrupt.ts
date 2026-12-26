// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { TestProject } from "vitest/node";

/**
 * Ctrl-C cancels the run and lets the test remove its stack. By default Vitest
 * ends at once, and with it the test lock, while the stack still runs.
 */
export default function setup({ vitest }: TestProject): void {
  process.removeAllListeners("SIGINT");
  process.on("SIGINT", () => {
    console.error("Interrupted: removing the test's stack, please wait.");
    process.exitCode = 130;
    void vitest.cancelCurrentRun("keyboard-input");
  });
}
