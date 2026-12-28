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

/** The names of the nginx variables in a text, without `$` or braces. */
const variables = (text: string) =>
  [...text.matchAll(/\$\{?(\w+)/g)].map((m) => m[1]);

/** The access log's format, as it is written in nginx.conf. */
const logFormat = (nginx: string) =>
  nginx.slice(
    nginx.indexOf("log_format timed"),
    nginx.indexOf(";", nginx.indexOf("log_format timed")),
  );

/**
 * The variables that the access log can hold: those of its format, and those
 * that a `map` puts in one of them. A map can cut its value out of its source,
 * so `inPart` counts the sources too.
 */
function logged(nginx: string, { inPart }: { inPart: boolean }): string[] {
  const maps = new Map(
    [...nginx.matchAll(/^map (\S+) \$(\w+) \{\n(.*?)^\}/gms)].map(
      ([, source, name, body]) => [name, inPart ? `${source} ${body}` : body],
    ),
  );
  const names = new Set(variables(logFormat(nginx)));
  // A set also visits what is added on the way: a map behind a map.
  for (const name of names)
    for (const v of variables(maps.get(name) ?? "")) names.add(v);
  return [...names];
}

/** The request headers that the access log can hold, whole or in part. */
const loggedHeaders = (nginx: string) =>
  logged(nginx, { inPart: true })
    .filter((v) => v.startsWith("http_"))
    .map((v) => v.slice("http_".length))
    .sort();

/** The variables with a full address that the access log holds as they are. */
const loggedAddresses = (nginx: string) =>
  logged(nginx, { inPart: false }).filter((v) =>
    /^(remote_addr|binary_remote_addr|http_x_forwarded_for|proxy_add_x_forwarded_for|http_cf_connecting_ip|realip_\w+)$/.test(
      v,
    ),
  );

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
    expect(loggedAddresses(nginx)).toEqual([]);
    expect(logFormat(nginx)).toContain("$gctp_peer");
    expect(logFormat(nginx)).toContain("$gctp_client");
  });

  it("notices a full address in the format or in a value of a logged map", () => {
    const nginx = infra("nginx.conf");
    expect(
      loggedAddresses(nginx.replace("'$gctp_peer ", () => "'$remote_addr ")),
    ).toEqual(["remote_addr"]);
    expect(
      loggedAddresses(
        nginx.replace(
          /(map \$remote_addr \$gctp_peer \{\n)/,
          (line) => `${line}  ~^10\\. $remote_addr;\n`,
        ),
      ),
    ).toEqual(["remote_addr"]);
  });

  it("request logs keep only the headers the policy accounts for", () => {
    // A new header in the log is new personal data in it: /privacy (the
    // "Technical data" item) and PRIVACY_VERSION change in the same PR.
    expect(loggedHeaders(infra("nginx.conf"))).toEqual([
      "referer",
      "user_agent",
      "x_forwarded_for", // shortened, see above
      "x_gctp_client",
    ]);
  });

  it.each([
    ["a value", "default $http_referer;", "default $http_cookie;"],
    [
      "a value in braces",
      "default $http_referer;",
      'default "${http_cookie}";',
    ],
    ["a source", "map $http_referer ", "map $http_cookie "],
    [
      "a value of a map behind the map",
      "map $http_referer $gctp_referer {",
      "map $request_id $gctp_other {\n  default $http_cookie;\n}\nmap $gctp_other $gctp_referer {",
    ],
  ])("notices a header in %s of a logged map", (_where, from, to) => {
    const nginx = infra("nginx.conf");
    // One space before a value, however the file lines them up.
    const changed = nginx.replace(/ +(?=\S+;$)/gm, " ").replace(from, () => to);
    expect(changed).toContain(to);
    expect(loggedHeaders(changed)).toContain("cookie");
  });

  it("ignores the headers of a map that isn't logged", () => {
    const nginx = infra("nginx.conf");
    expect(
      loggedHeaders(`map $uri $unused {\n  default $http_cookie;\n}\n${nginx}`),
    ).toEqual(loggedHeaders(nginx));
  });
});
