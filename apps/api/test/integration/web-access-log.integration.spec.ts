// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// What the web container writes in its access log, with a real nginx on
// infra/nginx.conf. Nothing listens behind it, so /api/ answers 502: the log
// line is the same.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, expect, it } from "vitest";

const infra = (file: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../../infra/${file}`, import.meta.url)),
    "utf8",
  );
/** The nginx that Dockerfile.web runs on. */
const IMAGE = /^FROM (nginx:\S+) AS runtime$/m.exec(
  infra("Dockerfile.web"),
)![1];
const RETURN = "/api/auth/google/callback";

let nginx: StartedTestContainer;

beforeAll(async () => {
  nginx = await new GenericContainer(IMAGE)
    .withCopyContentToContainer([
      {
        content: infra("nginx.conf"),
        target: "/etc/nginx/conf.d/default.conf",
      },
    ])
    .withTmpFs({ "/var/log/gctp": "rw" })
    .withExtraHosts([{ host: "api", ipAddress: "127.0.0.1" }])
    .withExposedPorts(80)
    .start();
});
afterAll(() => nginx?.stop());

/** The log line of one request, found by its user agent. */
async function logged(
  path: string,
  agent: string,
  headers: Record<string, string> = {},
) {
  const res = await fetch(
    `http://${nginx.getHost()}:${nginx.getMappedPort(80)}${path}`,
    { headers: { "User-Agent": agent, ...headers } },
  );
  await res.arrayBuffer();
  const log = () => nginx.exec(["cat", "/var/log/gctp/access.log"]);
  await expect.poll(async () => (await log()).output).toContain(`"${agent}"`);
  const { output } = await log();
  return output.split("\n").find((line) => line.includes(`"${agent}"`))!;
}

it("leaves out what follows the ? of Google's sign-in return address", async () => {
  const query = "?state=some-state&code=4%2Fsome-code&scope=email";
  const line = await logged(`${RETURN}${query}`, "return-address");
  expect(line).toContain(`"GET ${RETURN} HTTP/1.1" 502 `);
  expect(line).not.toMatch(/some-code|some-state|scope/);
});

it("leaves it out of the page that a request came from", async () => {
  const line = await logged("/favicon.ico", "came-from-return-address", {
    Referer: `https://app.test${RETURN}?code=some-code&state=some-state`,
  });
  expect(line).toContain(`"https://app.test${RETURN}" "came-from`);
  expect(line).not.toMatch(/some-code|some-state/);
});

it("logs every other address in full", async () => {
  const line = await logged("/api/caches?bbox=1,2,3,4&limit=5", "other", {
    Referer: "https://app.test/plan?step=find",
  });
  expect(line).toContain('"GET /api/caches?bbox=1,2,3,4&limit=5 HTTP/1.1" 502');
  expect(line).toContain('"https://app.test/plan?step=find" "other"');
  expect(await logged(RETURN, "no-query")).toContain(
    `"GET ${RETURN} HTTP/1.1" 502 `,
  );
  const start = await logged("/api/auth/google?x=1", "start");
  expect(start).toContain('"GET /api/auth/google?x=1 HTTP/1.1" 502 ');
  expect(start).toContain(' "-" "start"');
});
