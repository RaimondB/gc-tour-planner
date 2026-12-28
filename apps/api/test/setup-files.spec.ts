// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// What the images and the CI jobs run on: the package versions of the lockfile,
// and the server mode that the images set. Reads the files as text, and names
// the file and line of what is different.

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
const SETUP_FILES = [
  ...filesIn("infra", /^docker-compose.*\.ya?ml$/),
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

  it("finds a mode line, not one in a comment", () => {
    expect(modeLines("x", "a:\n  NODE_ENV: test\n  # NODE_ENV: old")).toEqual([
      "x:2: NODE_ENV: test",
    ]);
  });
});
