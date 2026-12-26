// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    uatProject: string;
    uatFolder: string;
  }
}

/**
 * Makes the names for the test's stack and folder, and removes both at the end:
 * here in Vitest's main process, which holds the test lock, because the test's own
 * process can be interrupted, crash or hang. It only knows the names made here, so
 * it can't reach a real UAT.
 *
 * A hard kill (SIGKILL) of the main process itself leaves all of it behind. Once
 * no program of the run is left, remove it by its name, `uat-script-test-<id>` in
 * `docker ps -a`. This leaves the images alone that other stacks share:
 *
 *     docker compose -p uat-script-test-<id> down --volumes --remove-orphans
 *     docker image ls --format '{{.Repository}}:{{.Tag}}' \
 *       --filter 'reference=uat-script-test-<id>-*' | xargs docker image rm
 *
 * and its folder, the `gctp-uat-test-*` in `/tmp` with that name in
 * `main/scripts/uat.mjs`.
 *
 * No test covers this. To try it: start `test:uat-command`, and once `docker ps`
 * shows `uat-script-test-*` containers, press Ctrl-C, press it twice, send SIGTERM,
 * close the terminal or kill the test's process. When the run's `vitest` process
 * has ended, these must show nothing of the run: `docker ps -a`, `docker volume ls`,
 * `docker network ls` and `docker image ls` (`uat-script-test-*`), and `ls /tmp`
 * (`gctp-uat-test-*`).
 */
export default function setup(vitest: TestProject): () => Promise<void> {
  const project = `uat-script-test-${randomBytes(4).toString("hex")}`;
  const folder = mkdtempSync(join(tmpdir(), "gctp-uat-test-"));
  vitest.provide("uatProject", project);
  vitest.provide("uatFolder", folder);

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^COMPOSE_/.test(name)),
  );
  /** `timeout` gives it a process group of its own: no Ctrl-C reaches it. */
  const run = (seconds: number, ...command: string[]) =>
    promisify(execFile)("timeout", ["-k", "5", `${seconds}`, ...command], {
      cwd: folder,
      env,
    });

  async function remove() {
    const errors: string[] = [];
    const step = async (what: string, action: () => unknown) => {
      try {
        await action();
      } catch (error) {
        errors.push(`\n- ${what}: ${(error as Error).message.trim()}`);
      }
    };
    await step("programs of the test", async () => {
      // Without its docker the command under test can't start anything more.
      for (const file of ["docker", "hold"])
        rmSync(join(folder, file), { force: true });
      // It holds this lock as long as something that it started still runs.
      const lock = join(folder, "main/.git/gctp-uat/lock");
      if (existsSync(lock)) await run(120, "flock", lock, "true");
    });
    await step(`containers, volumes and networks of ${project}`, () =>
      run(
        60,
        ...["docker", "compose", "-p", project],
        ...["down", "--volumes", "--remove-orphans"],
      ),
    );
    await step(`images ${project}-*`, async () => {
      const { stdout } = await run(
        30,
        ...["docker", "image", "ls", "--format", "{{.Repository}}:{{.Tag}}"],
        ...["--filter", `reference=${project}-*`],
      );
      const images = stdout.split("\n").filter(Boolean);
      if (images.length > 0) await run(60, "docker", "image", "rm", ...images);
    });
    await step(`folder ${folder}`, () =>
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 }),
    );
    if (errors.length === 0) return;
    process.exitCode = 1;
    console.error(`The test may have left these behind:${errors.join("")}`);
  }
  let removed: Promise<void> | undefined;
  const cleanUp = () => (removed ??= remove());

  // Vitest itself would end at once, and with it the test lock.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.removeAllListeners(signal);
    process.on(signal, () => {
      console.error("Interrupted, no result: removing the test's stack.");
      void cleanUp().then(() => process.exit(130));
    });
  }
  // Nobody reads the output any more once the terminal is closed.
  for (const stream of [process.stdout, process.stderr])
    stream.on("error", () => {});

  return cleanUp;
}
