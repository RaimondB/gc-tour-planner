// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// pnpm hard-links package files from one store, so an install or a removed
// node_modules in any worktree changes the link count of files that this
// worktree uses too. tsc's watcher took that for an edit, and the dev api
// restarted. Runs the real tsc-watch with the api's own watch options on a
// scratch project that is laid out like this repo.

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const api = fileURLToPath(new URL("..", import.meta.url));
const tscWatch = join(api, "node_modules/.bin/tsc-watch");

const INSTALLED = "node_modules/.pnpm/dep@1.0.0/node_modules/dep";
const WORKSPACE = "packages/shared";

let root: string;
let watchers: ChildProcess[];

beforeEach(() => {
  watchers = [];
  root = realpathSync(mkdtempSync(join(tmpdir(), "gctp-dev-watch-")));
  addPackage("dep", INSTALLED);
  addPackage("@scope/shared", WORKSPACE);
  write("apps/api/package.json", JSON.stringify({ type: "module" }));
  edit("v1");
});

afterEach(async () => {
  await Promise.all(watchers.map(stop));
  rmSync(root, { recursive: true, force: true });
});

function write(file: string, content: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
}

/** A package in `folder`, symlinked into the api's node_modules like pnpm does. */
function addPackage(name: string, folder: string) {
  write(
    `${folder}/package.json`,
    JSON.stringify({
      name,
      version: "1.0.0",
      type: "module",
      main: "./dist/index.js",
      types: "./dist/index.d.ts",
      exports: {
        ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
        "./values": { types: "./dist/index.d.ts", import: "./dist/index.js" },
      },
    }),
  );
  write(`${folder}/dist/index.js`, "export const value = 1;\n");
  write(`${folder}/dist/index.d.ts`, "export declare const value: number;\n");
  const link = join(root, "apps/api/node_modules", name);
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(join(root, folder), link);
}

/**
 * The "api": prints its version when it starts. The subpath import, as in
 * "@gctp/shared/tours", makes tsc watch the whole folder of that package.
 */
function edit(version: string) {
  write(
    "apps/api/src/main.ts",
    `import { value as a } from "dep";
import { value as b } from "@scope/shared/values";
declare const console: { log(...args: unknown[]): void };
console.log("started ${version}", a + b);
`,
  );
}

/** Starts tsc-watch; the result lists the versions that it started so far. */
function watch(name: string, overrides: object = {}) {
  write(
    `apps/api/tsconfig.${name}.json`,
    JSON.stringify({
      extends: join(api, "tsconfig.json"),
      compilerOptions: { rootDir: "src", types: [] },
      include: ["src/**/*"],
      ...overrides,
    }),
  );
  const out = `.dev/${name}`;
  const child = spawn(
    tscWatch,
    [
      ...["-p", `tsconfig.${name}.json`, "--outDir", out],
      ...["--onSuccess", `node ${out}/main.js`],
    ],
    // Its own process group, so that stop() also reaches tsc and the app.
    { cwd: join(root, "apps/api"), detached: true },
  );
  watchers.push(child);
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  return {
    starts: () => [...output.matchAll(/started (v\d)/g)].map((m) => m[1]),
    output: () => output,
  };
}

async function stop(child: ChildProcess) {
  if (child.pid === undefined) return;
  const closed = new Promise((resolve) => child.once("close", resolve));
  const running = child.exitCode === null && child.signalCode === null;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The whole group is gone already.
  }
  if (running) await closed;
}

it("restarts the dev api for an edit, not for a change to an installed package", async () => {
  const dev = watch("dev");
  // Has no watch options, so it shows when tsc has reported a change.
  const control = watch("control", {
    watchOptions: { excludeDirectories: [], excludeFiles: [] },
  });
  const until = async (condition: () => boolean) => {
    try {
      await expect.poll(condition, { timeout: 30_000 }).toBe(true);
    } catch {
      throw new Error(
        `timed out\ndev:\n${dev.output()}\ncontrol:\n${control.output()}`,
      );
    }
  };
  await until(() => dev.starts().length > 0 && control.starts().length > 0);

  // What an install elsewhere does: another link to the same file.
  let before = control.starts().length;
  linkSync(join(root, INSTALLED, "package.json"), join(root, "other-link"));
  rmSync(join(root, "other-link"));
  await until(() => control.starts().length > before);
  expect(dev.starts(), "after a hard link").toEqual(["v1"]);

  // What the first turbo run in a worktree does.
  before = control.starts().length;
  mkdirSync(join(root, WORKSPACE, ".turbo"));
  await until(() => control.starts().length > before);
  expect(dev.starts(), "after a new folder").toEqual(["v1"]);

  // Two edits: a second start for the first one would show up before "v3".
  edit("v2");
  await until(() => dev.starts().includes("v2"));
  edit("v3");
  await until(() => dev.starts().includes("v3"));
  expect(dev.starts()).toEqual(["v1", "v2", "v3"]);
});
