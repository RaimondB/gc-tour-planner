// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";

/**
 * Regression: random specs failed with "map canvas not found" because the page
 * lost its modules to net::ERR_NETWORK_CHANGED whenever a container started or
 * stopped on the host. `pnpm test:e2e` hides interface changes from Chromium
 * (scripts/lib/without-netlink.py); a bare `playwright test` fails here.
 *
 * The network it creates is a real change on the host: a Chromium outside
 * `pnpm test:e2e` can lose requests at that moment. Containers are not affected.
 */

const PREFIX = "gctp-e2e-network-change-";
const NETWORK = `${PREFIX}${process.pid}`;

test("a container network that comes and goes doesn't cut off page requests", async ({
  page,
}) => {
  const docker = (...args: string[]) =>
    execFileSync("docker", args, { stdio: "pipe" });
  try {
    docker("version");
  } catch (e) {
    if (process.env.CI) throw e; // CI has Docker; don't lose the check silently.
    test.skip(true, "needs Docker");
  }
  // Left behind by a run that was killed; only one run at a time has the lock.
  for (const old of docker("network", "ls", "-q", "-f", `name=^${PREFIX}`)
    .toString()
    .split("\n")
    .filter(Boolean))
    docker("network", "rm", old);
  const server = createServer((_, res) => {
    // A new connection per request, as when a page loads its modules.
    res.setHeader("Connection", "close");
    setTimeout(() => res.end("ok"), 50);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const failed: string[] = [];
  page.on("requestfailed", (r) => failed.push(r.failure()?.errorText ?? "?"));
  try {
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://localhost:${port}/`);
    const requests = page.evaluate(async () => {
      const end = Date.now() + 5_000;
      await Promise.all(
        Array.from({ length: 12 }, async (_, i) => {
          for (let n = 0; Date.now() < end; n++)
            await fetch(`/${i}-${n}`).catch(() => undefined);
        }),
      );
    });
    await page.waitForTimeout(500);
    docker("network", "create", NETWORK);
    await page.waitForTimeout(1_500);
    docker("network", "rm", NETWORK);
    await requests;
    expect(failed).toEqual([]);
  } finally {
    try {
      docker("network", "rm", NETWORK);
    } catch {
      // Already removed.
    }
    server.close();
  }
});
