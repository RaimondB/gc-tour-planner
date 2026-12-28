// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// The privacy policy must state what the deployment actually does (ADR-0045).
// These checks keep the published retention and its enforcement wired to the
// same settings: if someone changes one side only, CI fails.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Privacy } from "@gctp/shared";
import { describe, expect, it } from "vitest";

const infra = (file: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../../infra/${file}`, import.meta.url)),
    "utf8",
  );

/** The lines of one top-level compose service. */
function service(compose: string, name: string): string {
  const start = compose.indexOf(`\n  ${name}:\n`);
  expect(start, `service ${name}`).toBeGreaterThan(-1);
  const rest = compose.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z0-9-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe("privacy retention: published = enforced (ADR-0045)", () => {
  const compose = infra("docker-compose.yml");
  const logDays = `\${PRIVACY_LOG_RETENTION_DAYS:-${Privacy.DEFAULT_LOG_RETENTION_DAYS}}`;
  const backupDays = `\${PRIVACY_BACKUP_RETENTION_DAYS:-${Privacy.DEFAULT_BACKUP_RETENTION_DAYS}}`;

  it("the api publishes, and the web container enforces, the same log retention setting", () => {
    expect(service(compose, "api")).toContain(
      `PRIVACY_LOG_RETENTION_DAYS: ${logDays}`,
    );
    expect(service(compose, "web")).toContain(`LOG_RETENTION_DAYS: ${logDays}`);
  });

  it("the api gets the backup retention the operator's backup jobs prune with", () => {
    expect(service(compose, "api")).toContain(
      `PRIVACY_BACKUP_RETENTION_DAYS: ${backupDays}`,
    );
  });

  it("the web container keeps its logs in the pruned volume, never on stdout", () => {
    const web = service(compose, "web");
    expect(web).toContain("web-logs:/var/log/gctp");
    const nginx = infra("nginx.conf");
    expect(nginx).toMatch(/access_log \/var\/log\/gctp\/access\.log timed;/);
    expect(nginx).toMatch(/error_log \/var\/log\/gctp\/error\.log/);
    expect(infra("Dockerfile.web")).toContain(
      "/docker-entrypoint.d/90-gctp-log-retention.sh",
    );
    expect(infra("web/90-gctp-log-retention.sh")).toContain(
      'DAYS="${LOG_RETENTION_DAYS:-}"',
    );
  });

  it("request logs only ever contain shortened addresses", () => {
    const nginx = infra("nginx.conf");
    const format = nginx.slice(
      nginx.indexOf("log_format timed"),
      nginx.indexOf(";", nginx.indexOf("log_format timed")),
    );
    expect(format).not.toMatch(
      /\$remote_addr|\$http_x_forwarded_for|\$http_cf_connecting_ip|\$realip/,
    );
    expect(format).toContain("$gctp_peer");
    expect(format).toContain("$gctp_client");
  });

  it("request logs keep only the headers the policy accounts for", () => {
    const nginx = infra("nginx.conf");
    const format = nginx.slice(
      nginx.indexOf("log_format timed"),
      nginx.indexOf(";", nginx.indexOf("log_format timed")),
    );
    // A new header in the log is new personal data in it: /privacy (the
    // "Technical data" item) and PRIVACY_VERSION change in the same PR.
    // A `map` logs a header under another name, so its source counts too.
    const sources = [...nginx.matchAll(/^map (\S+) (\$\w+) \{$/gm)]
      .filter(([, , name]) => format.includes(name))
      .map(([, source]) => source);
    const headers = [
      ...`${format} ${sources.join(" ")}`.matchAll(/\$http_([a-z0-9_]+)/g),
    ].map((m) => m[1]);
    expect(headers.sort()).toEqual([
      "referer",
      "user_agent",
      "x_forwarded_for", // shortened, see above
      "x_gctp_client",
    ]);
  });
});
