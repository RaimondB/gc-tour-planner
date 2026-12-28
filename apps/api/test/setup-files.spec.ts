// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// What the images and the CI jobs run on: the package versions of the lockfile,
// the server mode that the images set, and ports that only this machine reaches.
// Reads the files as text, and names the file and line of what is different.

import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
const read = (file: string) => readFileSync(join(repo, file), "utf8");
const filesIn = (folder: string, name: RegExp) =>
  readdirSync(join(repo, folder), { recursive: true, encoding: "utf8" })
    .filter((file) => name.test(basename(file)))
    .map((file) => `${folder}/${file}`)
    .sort();

const COMPOSE = "infra/docker-compose.yml";
const COMPOSE_FILES = filesIn("infra", /^(docker-)?compose.*\.ya?ml$/);
const SETUP_FILES = [
  ...COMPOSE_FILES,
  ...filesIn("infra", /^Dockerfile/),
  ...filesIn(".github/workflows", /\.ya?ml$/),
];

/** Installs outside the workspace, so without its lockfile: exact versions. */
const ALLOWED: Record<string, RegExp> = {
  "infra/Dockerfile.migrate":
    /^npm install --omit=dev -g( [\w@/.-]+@\d+\.\d+\.\d+)+$/,
};

/** The commands of a file with their line, without comments. */
function commands(text: string) {
  const found: { line: number; command: string }[] = [];
  let open: { line: number; command: string } | null = null;
  text.split("\n").forEach((raw, index) => {
    const code = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!code) return;
    const more = code.endsWith("\\");
    const part = more ? code.slice(0, -1).trim() : code;
    if (open) open.command += ` ${part}`;
    else open = { line: index + 1, command: part };
    if (more) return;
    for (const command of open.command.split(/&&|\|\|?|;/)) {
      found.push({ line: open.line, command: command.trim() });
    }
    open = null;
  });
  return found;
}

const INSTALL =
  /\b(?:pnpm|npm|yarn)(?: +-\S+(?: +[@.]\S+)?)* +(?:install|i|ci|add)\b.*$/;

/** `file:line: command` of every install that can choose its own versions. */
function inexactInstalls(file: string, text: string) {
  return commands(text).flatMap(({ line, command }) => {
    const install = INSTALL.exec(command)?.[0];
    if (!install || ALLOWED[file]?.test(install)) return [];
    const exact =
      /^pnpm\b.* --frozen-lockfile(?: |$)/.test(install) &&
      !/--no-frozen-lockfile|--frozen-lockfile=/.test(install);
    return exact ? [] : [`${file}:${line}: ${install}`];
  });
}

/** `file:line` of every line that sets the server mode. */
const modeLines = (file: string, text: string) =>
  commands(text)
    .filter(({ command }) => /\bNODE_ENV\b/.test(command))
    .map(({ line, command }) => `${file}:${line}: ${command}`);

/**
 * One way to write a port, so that plain text shows who reaches it: `ports:`
 * alone on a line, then a line `- "127.0.0.1:..."` for each port. `refused` has
 * `file:line: code` of everything else about ports, also when compose would
 * accept it, and of what can open ports in another way.
 */
function composePorts(file: string, text: string) {
  const lines = text
    .split("\n")
    .map((raw, index) => ({
      code: raw.trimEnd(),
      at: `${file}:${index + 1}: ${raw.trim()}`,
    }))
    .filter(({ code }) => !/^\s*(#|$)/.test(code));
  const published: string[] = [];
  const refused: string[] = [];
  lines.forEach(({ code, at }, index) => {
    const other = /\b(network_mode|extends|include)\b/.exec(code)?.[0];
    if (other)
      refused.push(`${at} (don't use ${other} in a compose file here)`);
    if (!/\bports\b/.test(code)) return;
    const below = lines.slice(index + 1);
    const end = below.findIndex((line) => !/^\s*-/.test(line.code));
    const items = end < 0 ? below : below.slice(0, end);
    if (!/^\s+ports:$/.test(code) || items.length === 0) refused.push(at);
    for (const item of items) {
      const port = /^\s+- "(127\.0\.0\.1:[^"]+)"$/.exec(item.code)?.[1];
      if (port) published.push(port);
      else refused.push(item.at);
    }
  });
  return { published, refused };
}

describe("the setup files", () => {
  it("install exactly the versions of the lockfile", () => {
    expect(SETUP_FILES).toEqual(
      expect.arrayContaining([
        COMPOSE,
        "infra/Dockerfile.api",
        "infra/Dockerfile.jobs",
        "infra/Dockerfile.web",
        "infra/Dockerfile.migrate",
        ".github/workflows/ci.yml",
      ]),
    );
    expect(
      SETUP_FILES.flatMap((file) => inexactInstalls(file, read(file))),
      "use `pnpm install --frozen-lockfile`",
    ).toEqual([]);
  });

  it("leave the server mode to the images: production", () => {
    expect(
      modeLines(COMPOSE, read(COMPOSE)),
      "remove NODE_ENV: the images set it",
    ).toEqual([]);
    for (const file of ["infra/Dockerfile.api", "infra/Dockerfile.jobs"]) {
      expect(read(file), file).toMatch(/^ENV NODE_ENV=production$/m);
    }
  });

  it("publish ports on this machine only", () => {
    expect(COMPOSE_FILES).toEqual([
      "infra/docker-compose.dev.yml",
      "infra/docker-compose.pentest.yml",
      COMPOSE,
    ]);
    expect(
      COMPOSE_FILES.flatMap((file) => composePorts(file, read(file)).refused),
      'write a port as `- "127.0.0.1:<host port>:<port>"` below `ports:`',
    ).toEqual([]);
  });

  it("publish only the routing service of a deployment", () => {
    expect(composePorts(COMPOSE, read(COMPOSE)).published).toEqual([
      "127.0.0.1:${OSRM_PORT}:5000",
    ]);
  });
});

describe("the check itself", () => {
  const inexact = (text: string) => inexactInstalls("x", text);

  it.each([
    "RUN pnpm install",
    "RUN pnpm i",
    "RUN pnpm install --frozen-lockfile=false",
    "RUN pnpm install --no-frozen-lockfile",
    "RUN pnpm install --frozen-lockfile --no-frozen-lockfile",
    "RUN pnpm --filter @gctp/api install",
    "RUN corepack enable && pnpm add left-pad",
    "RUN npm install -g some-tool@1.2.3",
    "      - run: npm ci",
    "      - run: yarn install",
  ])("finds: %s", (line) => {
    expect(inexact(`# first line\n${line}`)).toEqual([
      expect.stringMatching(/^x:2: /),
    ]);
  });

  it.each([
    "RUN pnpm install --frozen-lockfile",
    "RUN pnpm install \\\n  --frozen-lockfile",
    "RUN pnpm install --frozen-lockfile --prod && pnpm build",
    "# RUN pnpm install",
    "  run: pnpm --filter @gctp/web exec playwright install --with-deps chromium",
    "RUN apt-get install -y curl",
  ])("accepts: %s", (text) => {
    expect(inexact(text)).toEqual([]);
  });

  it("allows the migration tools only with exact versions", () => {
    const file = "infra/Dockerfile.migrate";
    const run = "RUN npm install --omit=dev -g node-pg-migrate@";
    expect(inexactInstalls(file, `${run}7.6.1 pg@8.13.1`)).toEqual([]);
    expect(inexactInstalls(file, `${run}7.6.1 pg`)).toHaveLength(1);
    expect(inexactInstalls(file, `${run}^7.6.1`)).toHaveLength(1);
  });

  it.each([
    ["no address", ' ports:\n  - "8080:80"', 2],
    ["a setting first", ' ports:\n  - "${WEB_PORT:-8080}:80"', 2],
    ["all addresses", ' ports:\n  - "0.0.0.0:8080:80"', 2],
    ["the second", ' ports:\n  - "127.0.0.1:1:1"\n\n  # b\n  - "2:2"', 5],
    ["not indented", ' ports:\n- "8080:80"', 2],
    ["the long form", " ports:\n  - target: 80\n    published: 8080", 2],
    ["in brackets", ' ports: ["127.0.0.1:1:1"]', 1],
    ["in brackets below", ' ports:\n  ["8080:80"]', 1],
    ["a service on one line", ' web: { ports: ["8080:80"] }', 1],
    ["a space before the colon", ' ports :\n  - "127.0.0.1:1:1"', 1],
    ["a key in quotes", ' "ports":\n  - "127.0.0.1:1:1"', 1],
    ["a tag", ' ports: !override\n  - "127.0.0.1:1:1"', 1],
    ["a tag alone on the line", ' ports:\n  !override\n  - "8080:80"', 1],
    ["an anchor alone on the line", ' ports:\n  &web\n  - "8080:80"', 1],
    ["an alias", " ports: *web", 1],
  ])("refuses: %s", (_form, text, line) => {
    expect(composePorts("x", text).refused).toContainEqual(
      expect.stringMatching(new RegExp(`^x:${line}: `)),
    );
  });

  it.each([
    ["network_mode", " network_mode: host"],
    ["extends", " extends:\n  file: other.yml"],
    ["include", "include:\n  - other.yml"],
  ])("refuses, with its own advice: %s", (key, text) => {
    expect(composePorts("x", text).refused).toEqual([
      `x:1: ${text.split("\n")[0]!.trim()} (don't use ${key} in a compose file here)`,
    ]);
  });

  it("accepts ports on this machine, and no port", () => {
    const port = '    ports: \n      # why\n      - "127.0.0.1:1:2"\r\n';
    const none = "    # ports: none\n    volumes:\n      - data:/data\n";
    expect(composePorts("x", port + none + port)).toEqual({
      published: ["127.0.0.1:1:2", "127.0.0.1:1:2"],
      refused: [],
    });
  });

  it("finds a mode line, not one in a comment", () => {
    expect(modeLines("x", "a:\n  NODE_ENV: test\n  # NODE_ENV: old")).toEqual([
      "x:2: NODE_ENV: test",
    ]);
  });
});
