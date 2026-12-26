// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { TestProject } from "vitest/node";

/**
 * Ctrl-C, a stop or a closed terminal cancels the run and lets the test remove
 * its stack. By default Vitest ends at once, and with it the test lock, while the
 * stack still runs.
 *
 * No test covers this. To try it: start `test:uat-command`, and once `docker ps`
 * shows `uat-script-test-*` containers, press Ctrl-C, press it twice, send SIGTERM
 * or close the terminal. When the run's `vitest` process has ended, these must
 * show nothing of the run: `docker ps -a`, `docker volume ls`, `docker network ls`
 * and `docker image ls` (`uat-script-test-*`), and `ls /tmp` (`gctp-uat-test-*`).
 */
export default function setup({ vitest }: TestProject): void {
  // Nobody reads the output any more once the terminal is closed.
  for (const stream of [process.stdout, process.stderr])
    stream.on("error", () => {});

  let interrupted = false;
  const interrupt = () => {
    // Vitest takes a second cancel as a reason to kill the test's clean-up.
    if (interrupted) return console.error("Still cleaning up, please wait.");
    interrupted = true;
    console.error("Interrupted, no result: removing the test's stack.");
    process.exitCode = 130;
    void vitest.cancelCurrentRun("keyboard-input");
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.removeAllListeners(signal);
    process.on(signal, interrupt);
  }
}
