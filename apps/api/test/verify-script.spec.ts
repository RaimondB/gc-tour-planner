// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// `pnpm verify` is the evidence for a push, so a failed or skipped check must
// never look like a pass. Runs the real scripts/verify.sh in a scratch git
// checkout, with stand-ins for pnpm, docker and lychee.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repo = fileURLToPath(new URL("../../..", import.meta.url));

const CHECKS = [
  "format",
  "lint",
  "typecheck",
  "build",
  "unit",
  "integration",
  "e2e",
  "licence",
  "docs-link",
];

// The real one, for how it passes on an interrupt. Its stand-in comes first on
// the PATH of the script under test.
const realPnpm = execFileSync("bash", ["-c", "command -v pnpm"], {
  encoding: "utf8",
}).trim();

// Logs each call. EDIT_ON, FAIL_ON and BLOCK_ON are glob patterns for the
// arguments. An interrupted pnpm can exit 0, so the blocked one does.
const FAKE = `#!/usr/bin/env bash
case "$*" in "ps" | "--version") exit ;; esac
case "$*" in "test --"*) echo "ERROR Unknown option"; exit 1 ;; esac # as the real pnpm
echo "$(basename "$0") $* [force=\${TURBO_FORCE:-} url=\${E2E_BASE_URL:-} ci=\${CI:-}]" >>"$CALLS"
case "$*" in \${EDIT_ON:-}) echo edited >>tracked ;; esac
case "$*" in \${FAIL_ON:-}) echo "some failure output"; exit 1 ;; esac
case "$*" in \${BLOCK_ON:-}) trap "exit 0" INT; touch "$CALLS.blocked"; sleep 20 ;; esac
`;

describe("scripts/verify.sh", () => {
  let root: string;
  let checkout: string;
  let calls: string;
  let devStack: ChildProcess | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "gctp-verify-script-"));
    checkout = join(root, "checkout");
    calls = join(root, "calls");
    writeFileSync(calls, "");
    mkdirSync(join(root, "bin"));
    for (const name of ["pnpm", "docker", "lychee"]) setTool(name, FAKE);
    mkdirSync(join(checkout, "scripts"), { recursive: true });
    for (const file of ["package.json", "scripts/verify.sh", "scripts/lib"]) {
      cpSync(join(repo, file), join(checkout, file), { recursive: true });
    }
    writeFileSync(join(checkout, "tracked"), "");
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
    startDevStack();
  });

  afterEach(() => {
    devStack?.kill();
    rmSync(root, { recursive: true, force: true });
  });

  const env = () => ({
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    CALLS: calls,
  });

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: checkout, env: env(), encoding: "utf8" });

  const setTool = (name: string, script: string) =>
    writeFileSync(join(root, "bin", name), script, { mode: 0o755 });

  const MISSING_TOOL = "#!/bin/sh\nexit 127\n";

  /** A process that looks like the dev.sh that registered this checkout's slot. */
  function startDevStack() {
    devStack = spawn(process.execPath, [
      "-e",
      "setTimeout(() => {}, 60000)",
      "dev.sh",
    ]);
    const slot = join(checkout, ".git/gctp-dev-slots/0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, "pid"), String(devStack.pid));
  }

  function verify(
    args: string[] = [],
    extraEnv: Record<string, string> = {},
    cwd = checkout,
  ) {
    const run = spawnSync("bash", ["scripts/verify.sh", ...args], {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
      env: { ...env(), ...extraEnv },
    });
    const summary = run.stdout.split("```")[1] ?? "";
    const rows = Object.fromEntries(
      summary
        .split("\n")
        .map((line) => line.split(/\s+/))
        .filter(([name]) => CHECKS.includes(name))
        .map(([name, result]) => [name, result]),
    );
    return { ...run, summary, rows, calls: readFileSync(calls, "utf8") };
  }

  /** Ctrl-C (SIGINT to the whole process group) while the lint check runs. */
  async function interrupt(command: string) {
    const shell = spawn("bash", ["-c", `${command} lint && echo NEXT`], {
      cwd: checkout,
      detached: true,
      // corepack finds its pnpm under HOME.
      env: { ...env(), HOME: process.env.HOME, BLOCK_ON: "run lint *" },
    });
    let output = "";
    shell.stdout.on("data", (data) => (output += data));
    shell.stderr.on("data", (data) => (output += data));
    const closed = new Promise<number | null>((resolve) =>
      shell.on("close", resolve),
    );
    await expect
      .poll(() => existsSync(`${calls}.blocked`), { timeout: 10_000 })
      .toBe(true);
    process.kill(-shell.pid!, "SIGINT");
    return { status: await closed, output };
  }

  const all = (result: string, except: Record<string, string> = {}) => ({
    ...Object.fromEntries(CHECKS.map((name) => [name, result])),
    ...except,
  });

  it("passes with exit code 0 only when every check ran and passed", () => {
    const run = verify();
    expect(run.rows).toEqual(all("pass"));
    expect(run.summary).toContain("PASS (9 passed, 0 failed, 0 skipped)");
    expect(run.status).toBe(0);
  });

  it.each([
    ["format:check", "format"],
    ["run lint *", "lint"],
    ["run typecheck *", "typecheck"],
    ["run build *", "build"],
    ["run test *", "unit"],
    ["*test:integration", "integration"],
    ["exec turbo run build*", "integration"],
    ["test:e2e", "e2e"],
    ["licenses:check", "licence"],
    ["--offline*", "docs-link"],
  ])("runs the other checks when '%s' fails", (failOn, name) => {
    const run = verify([], { FAIL_ON: failOn });
    expect(run.rows).toEqual(all("pass", { [name]: "FAIL" }));
    expect(run.summary).toContain("FAIL (8 passed, 1 failed, 0 skipped)");
    expect(run.status).toBe(1);
  });

  it.each([
    ["docker", "integration", "Docker is not available"],
    ["lychee", "docs-link", "lychee is not installed"],
  ])("reports a skip without %s, and doesn't exit 0", (tool, name, reason) => {
    setTool(tool, MISSING_TOOL);
    const run = verify();
    expect(run.rows).toEqual(all("pass", { [name]: "SKIPPED" }));
    expect(run.summary).toContain("INCOMPLETE (8 passed, 0 failed, 1 skipped)");
    expect(run.summary).toContain(reason);
    expect(run.stderr).toContain(`! ${name} will be skipped: ${reason}`);
    expect(run.status).toBe(2);
  });

  it("skips e2e when this checkout's dev stack is not running", () => {
    devStack?.kill("SIGKILL");
    rmSync(join(checkout, ".git/gctp-dev-slots"), { recursive: true });
    const run = verify();
    expect(run.rows).toEqual(all("pass", { e2e: "SKIPPED" }));
    expect(run.calls).not.toContain("test:e2e");
    expect(run.status).toBe(2);
  });

  it("reports a failure as a failure when another check is skipped", () => {
    setTool("lychee", MISSING_TOOL);
    const run = verify([], { FAIL_ON: "run lint *" });
    expect(run.rows).toEqual(
      all("pass", { lint: "FAIL", "docs-link": "SKIPPED" }),
    );
    expect(run.status).toBe(1);
  });

  it("runs only the selected checks and lists the others as skipped", () => {
    const run = verify(["docs-link", "lint"]);
    expect(run.rows).toEqual(
      all("SKIPPED", { "docs-link": "pass", lint: "pass" }),
    );
    expect(run.summary).toContain("not selected");
    expect(run.calls.trim().split("\n")).toHaveLength(2);
    expect(run.summary).toContain("INCOMPLETE (2 passed, 0 failed, 7 skipped)");
    expect(run.summary).toContain("every selected check passed");
    expect(run.status).toBe(2);
  });

  it("doesn't say that every selected check passed when one didn't", () => {
    const passed = "every selected check passed";
    expect(verify().summary).not.toContain(passed);
    expect(
      verify(["lint", "e2e"], { FAIL_ON: "run lint *" }).summary,
    ).not.toContain(passed);
    expect(verify(["lint"], { EDIT_ON: "run lint *" }).summary).not.toContain(
      passed,
    );
    setTool("lychee", MISSING_TOOL);
    expect(verify(["lint", "docs-link"]).summary).not.toContain(passed);
  });

  it("says that the licence check doesn't cover the dependencies", () => {
    expect(verify().summary).toMatch(/licence .*not the dependencies/);
  });

  it("refuses an unknown check without running anything", () => {
    const run = verify(["lint", "e2"]);
    expect(run.stderr).toContain("unknown check 'e2'");
    expect(run.calls).toBe("");
    expect(run.status).toBe(64);
  });

  it("stops the caller's next command when interrupted through pnpm", async () => {
    const run = await interrupt(`'${realPnpm}' verify`);
    expect(run.output).toContain("interrupted: no result");
    expect(run.output).not.toContain("NEXT");
    expect(run.output).not.toContain("pnpm verify: ");
    expect(run.status).toBe(130);
  }, 20_000);

  it("exits 130 without a summary when the script itself is interrupted", async () => {
    const run = await interrupt("scripts/verify.sh");
    expect(run.output).toContain("interrupted: no result");
    expect(run.output).not.toContain("pnpm verify: ");
    expect(run.status).toBe(130);
  }, 20_000);

  it("skips e2e when only other worktrees' dev stacks are running", () => {
    const linked = join(root, "linked");
    git("worktree", "add", "-q", linked);
    const slot = join(checkout, ".git/gctp-dev-slots/1");
    mkdirSync(slot);
    writeFileSync(join(slot, "worktree"), join(root, "another"));
    writeFileSync(join(slot, "pid"), String(devStack?.pid));
    const run = verify([], {}, linked);
    expect(run.rows).toEqual(all("pass", { e2e: "SKIPPED" }));
    expect(run.calls).not.toContain("test:e2e");
  });

  it("names the commit and whether there were uncommitted changes", () => {
    const commit = git("rev-parse", "--short=12", "HEAD").trim();
    expect(verify().summary).toContain(`${commit}, no uncommitted changes`);
    writeFileSync(join(checkout, "new-file"), "");
    expect(verify().summary).toContain(`${commit}, WITH UNCOMMITTED CHANGES`);
  });

  it("is incomplete when a file changes during the run, also in a dirty tree", () => {
    appendFileSync(join(checkout, "tracked"), "already dirty\n");
    const run = verify([], { EDIT_ON: "run typecheck *" });
    expect(run.summary).toContain("FILES CHANGED DURING THE RUN");
    expect(run.status).toBe(2);
  });

  it("keeps paths, the hostname and command output out of the summary", () => {
    const run = verify([], { FAIL_ON: "run lint *" });
    expect(run.stdout).toContain("some failure output");
    expect(run.summary).not.toContain("some failure output");
    expect(run.summary).not.toContain(root);
    expect(run.summary).not.toContain(hostname());
  });

  it("runs turbo's checks fresh, and e2e on this checkout's stack without retries", () => {
    const run = verify([], { E2E_BASE_URL: "http://elsewhere", CI: "1" });
    for (const script of ["lint", "typecheck", "build", "test"]) {
      expect(run.calls).toContain(
        `pnpm run ${script} --continue=dependencies-successful [force=true url= ci=]`,
      );
    }
    expect(run.calls).toContain("pnpm test:e2e [force= url= ci=]");
  });

  it("gives lychee the arguments of the docs-links CI job", () => {
    const ci = readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8");
    const block = /args: >-\n([\s\S]*?)\n\s*fail:/.exec(ci)?.[1] ?? "";
    const args = block.trim().split(/\s+/).join(" ").replaceAll("'", "");
    expect(args).toContain("--offline");
    expect(verify(["docs-link"]).calls).toContain(`lychee ${args} [`);
  });
});
