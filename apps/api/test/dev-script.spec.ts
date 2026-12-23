// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// The api and web import the *built* packages/shared and packages/db. After a
// pull that changed them, `pnpm dev` started the api against the old build and
// it didn't compile. Runs the real scripts/dev.sh in a scratch checkout, with
// stand-ins for docker and pnpm.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repo = fileURLToPath(new URL("../../..", import.meta.url));

// Like `tsc` on a composite project: a tsconfig.tsbuildinfo that is up to date
// with the source means nothing is emitted, even when dist is gone or old.
const FAKE_PNPM = `#!/usr/bin/env bash
build() {
  [ -f "packages/$1/tsconfig.tsbuildinfo" ] && return
  mkdir -p "packages/$1/dist" && cp "packages/$1/src/v" "packages/$1/dist/v"
}
case "$*" in
  *"@gctp/api dev"*)
    echo "api runs with shared=$(cat packages/shared/dist/v) db=$(cat packages/db/dist/v)" ;;
  *build*)
    for name in shared db; do
      case "$*" in *"@gctp/$name"*) build "$name" ;; esac
    done ;;
esac
`;

describe("scripts/dev.sh", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "gctp-dev-script-"));
    mkdirSync(join(root, "scripts"));
    for (const file of ["scripts/dev.sh", "scripts/lib"]) {
      cpSync(join(repo, file), join(root, file), { recursive: true });
    }
    for (const dir of ["bin", "infra", "node_modules"]) {
      mkdirSync(join(root, dir));
    }
    writeFileSync(join(root, "infra/docker-compose.dev.yml"), "");
    writeFileSync(join(root, "bin/docker"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(root, "bin/pnpm"), FAKE_PNPM, { mode: 0o755 });
    for (const name of ["shared", "db"]) {
      mkdirSync(join(root, "packages", name, "src"), { recursive: true });
      mkdirSync(join(root, "packages", name, "dist"));
      writeFileSync(join(root, "packages", name, "src/v"), "new");
      writeFileSync(join(root, "packages", name, "dist/v"), "old");
    }
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const runDev = () =>
    spawnSync("bash", ["scripts/dev.sh"], {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        // The scratch checkout is not a git worktree, wherever tmpdir is.
        GIT_CEILING_DIRECTORIES: tmpdir(),
        OSRM_URL_DEV: "http://127.0.0.1:1",
      },
    });

  it("rebuilds the shared packages before the api starts", () => {
    expect(runDev().stdout).toContain("api runs with shared=new db=new");
  });

  it("rebuilds them when tsc's build info claims they are up to date", () => {
    for (const name of ["shared", "db"]) {
      writeFileSync(join(root, "packages", name, "tsconfig.tsbuildinfo"), "");
      rmSync(join(root, "packages", name, "dist"), { recursive: true });
    }
    expect(runDev().stdout).toContain("api runs with shared=new db=new");
  });
});

// `pnpm build` empties apps/api/dist. When the dev api ran from there, a build
// (also the one in `pnpm verify`) could delete main.js just as tsc-watch
// restarted it, and the api stayed down.
it("runs the dev api from another folder than the one `pnpm build` empties", () => {
  const { scripts } = JSON.parse(
    readFileSync(join(repo, "apps/api/package.json"), "utf8"),
  ) as { scripts: Record<string, string> };
  expect(scripts.build).toBe("nest build");
  expect(scripts.dev).toContain("--outDir .dev/dist");
  expect(scripts.dev).toContain("node .dev/dist/main.js");
});
