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

type Port = { line: number; port: string };

/** The entries of a `[...]` that starts in line `from` and can go on below it. */
function flowPorts(lines: string[], from: number, start: string): Port[] {
  const found: Port[] = [];
  let entry: Port | null = null;
  let depth = 0;
  let quote = "";
  for (let line = from; line < lines.length; line++) {
    for (const char of line === from ? start : lines[line]!) {
      if (quote) quote = char === quote ? "" : quote;
      else if (`"'`.includes(char)) quote = char;
      else if ("[{".includes(char) && depth++ === 0) continue;
      else if ("]}".includes(char) && --depth === 0) return found;
      else if (char === "," && depth === 1) {
        entry = null;
        continue;
      }
      if (entry) entry.port += char;
      else if (char.trim()) {
        entry = { line: line + 1, port: char };
        found.push(entry);
      }
    }
  }
  return found;
}

/** The `- ` entries below line `key`, each with the lines that belong to it. */
function listedPorts(lines: string[], key: number): Port[] {
  const indent = (line: string) => line.search(/\S/);
  const found: Port[] = [];
  for (let line = key + 1; line < lines.length; line++) {
    const code = lines[line]!;
    if (!code.trim()) continue;
    if (found.length === 0 && /^\s+\[/.test(code)) {
      return flowPorts(lines, line, code);
    }
    const item = /^\s*-\s+(.*)$/.exec(code);
    if (item && indent(code) >= indent(lines[key]!)) {
      found.push({ line: line + 1, port: item[1]! });
    } else if (indent(code) > indent(lines[key]!) && found.length > 0) {
      found.at(-1)!.port += `, ${code.trim()}`;
    } else break;
  }
  return found;
}

/** Every port that a compose file publishes, in the short and the long form. */
function publishedPorts(text: string): Port[] {
  const lines = text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, "").trimEnd());
  return lines.flatMap((code, index) => {
    const value = /(?:^|[\s{,])["']?ports["']?:(?:\s+!\w+)?(?:\s+(.*))?$/.exec(
      code,
    );
    if (!value) return [];
    const start = value[1] ?? "";
    if (start.startsWith("[")) return flowPorts(lines, index, start);
    return start
      ? [{ line: index + 1, port: start }]
      : listedPorts(lines, index);
  });
}

/** `file:line: port` of every port that other computers could reach. */
const openPorts = (file: string, text: string) =>
  publishedPorts(text)
    .filter(
      ({ port }) =>
        !/^["']?127\.0\.0\.1:/.test(port) &&
        !/(^|[\s{,])["']?host_ip["']?:\s*(["']?)127\.0\.0\.1\2\s*(,|\}|$)/.test(
          port,
        ),
    )
    .map(({ line, port }) => `${file}:${line}: ${port}`);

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
      COMPOSE_FILES.flatMap((file) => openPorts(file, read(file))),
      "put 127.0.0.1: in front of the port",
    ).toEqual([]);
  });

  it("publish only the database and the routing service of a deployment", () => {
    expect(publishedPorts(read(COMPOSE)).map(({ port }) => port)).toEqual([
      '"127.0.0.1:${POSTGRES_PORT}:5432"',
      '"127.0.0.1:${OSRM_PORT}:5000"',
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
    ["short", 'ports:\n  - "8080:80"', 2],
    ["short, with a setting", 'ports:\n  - "${WEB_PORT:-8080}:80"', 2],
    ["short, all addresses", "ports:\n  - 0.0.0.0:8080:80", 2],
    ["short, not indented", "ports:\n- 8080:80", 2],
    ["only the container's port", 'ports:\n  - "80"', 2],
    ["in brackets", 'ports: ["8080:80"]', 1],
    ["in brackets, on the next line", 'ports:\n  ["8080:80"]', 2],
    ["short, with a tag", 'ports: !override\n  - "8080:80"', 2],
    ["in brackets, the second", 'ports: ["127.0.0.1:1:1",\n  "2:2"]', 2],
    ["with a tag", 'ports: !override ["8080:80"]', 1],
    ["in a service on one line", 'web: { ports: ["8080:80"], tty: true }', 1],
    ["long", "ports:\n  - target: 80\n    published: 8080", 2],
    ["long, in braces", "ports:\n  - { target: 80, published: 8080 }", 2],
    [
      "long, another address",
      'ports:\n  - target: 80\n    published: 8080\n    host_ip: "0.0.0.0"',
      2,
    ],
    ["an alias", "ports: *shared", 1],
  ])("finds an open port: %s", (_form, text, line) => {
    expect(openPorts("x", text)).toEqual([
      expect.stringMatching(new RegExp(`^x:${line}: `)),
    ]);
  });

  it.each([
    ["short", 'ports:\n  - "127.0.0.1:${WEB_PORT:-8080}:80" # note\ntty: true'],
    ["in brackets", 'web: { ports: !override ["127.0.0.1::80"], tty: true }'],
    [
      "long",
      "ports:\n  - target: 80\n    published: 8080\n    host_ip: 127.0.0.1\n",
    ],
    ["long, in braces", "ports: [{ target: 80, host_ip: '127.0.0.1' }]"],
    ["none", "ports: !reset []\nvolumes:\n  - data:/data"],
    ["in a comment", '# ports: ["8080:80"]\n# ports:\n#   - "8080:80"'],
    ["another list after it", 'ports:\n  - "127.0.0.1:1:1"\ndns:\n  - 1.1.1.1'],
  ])("accepts a port: %s", (_form, text) => {
    expect(openPorts("x", text)).toEqual([]);
  });

  it("finds a mode line, not one in a comment", () => {
    expect(modeLines("x", "a:\n  NODE_ENV: test\n  # NODE_ENV: old")).toEqual([
      "x:2: NODE_ENV: test",
    ]);
  });
});
