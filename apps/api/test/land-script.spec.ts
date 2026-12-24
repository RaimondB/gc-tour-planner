// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// `pnpm land` merges what the owner approved and nothing else, so everything
// that differs from it, or that can't be read, must stop it before the first
// change. Runs the real scripts/land.mjs with a stand-in for gh that keeps
// GitHub's state in a file and refuses calls it doesn't know.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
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

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const TITLE = "fix(web): keep the plan after a reload";
const API = "repos/RaimondB/gc-tour-planner";

// Like GitHub, it merges only a marked commit that is still the PR's last one.
const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
const call = args.join(" ");
appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
const gh = JSON.parse(readFileSync(process.env.STATE, "utf8"));
const save = () => writeFileSync(process.env.STATE, JSON.stringify(gh));
const fail = (message) => { console.error(message); process.exit(1); };
const broken = Object.keys(gh.broken).find((part) => call.includes(part));
const afterMerge = readFileSync(process.env.CALLS, "utf8").includes('["pr","merge"');
if (broken && (!gh.breakAfterMerge || afterMerge)) {
  if (gh.broken[broken] === null) fail("HTTP 502");
  console.log(gh.broken[broken]);
  process.exit();
}
const api = "${API}/";
const commit = api + "commits/" + gh.pr.head.sha;
const full = (key, items) =>
  console.log(JSON.stringify({ total_count: items.length, [key]: items }));
if (call === "api " + api + "pulls/12") console.log(JSON.stringify(gh.pr));
else if (call === "api " + api + "compare/main..." + gh.pr.head.sha)
  console.log(JSON.stringify({ behind_by: gh.behind }));
else if (call === "api " + commit + "/check-runs?per_page=100") full("check_runs", gh.runs);
else if (call === "api " + commit + "/check-suites?per_page=100") full("check_suites", gh.suites);
else if (call === "api " + commit + "/status?per_page=100") full("statuses", gh.statuses);
else if (args[0] === "api" && args[1] === "--method" && args[2] === "POST" && args[3].startsWith(api + "statuses/")) {
  gh.marked = args[3].slice((api + "statuses/").length);
  save();
  console.log("{}");
} else if (args[0] === "pr" && args[1] === "merge") {
  if (gh.mergeFails) fail("the base branch policy prohibits the merge");
  if (gh.marked !== gh.pr.head.sha || args.at(-1) !== gh.pr.head.sha) fail("not allowed");
  Object.assign(gh.pr, { merged: true, state: "closed" });
  save();
  if (gh.connectionLost) fail("connection reset");
} else fail("the stand-in for gh doesn't know: " + call);
`;

const run = (
  name: string,
  conclusion: string | null = "success",
  id = 15368,
) => ({
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  app: { id },
});

const readyToLand = () => ({
  pr: {
    number: 12,
    title: TITLE,
    state: "open",
    draft: false,
    merged: false,
    base: { ref: "main" },
    head: { sha: HEAD },
  },
  behind: 0,
  runs: [run("build"), run("licenses"), run("integration", "skipped")],
  suites: [
    { app: { id: 15368 }, status: "completed", conclusion: "success" },
    // Another app's suite that never runs anything, as on the real repository.
    { app: { id: 9426 }, status: "queued", conclusion: null },
  ],
  statuses: [] as { context: string; state: string }[],
  /** Part of a call → what it prints instead, or null for a failure. */
  broken: {} as Record<string, string | null>,
  breakAfterMerge: false,
  mergeFails: false,
  connectionLost: false,
});
type State = ReturnType<typeof readyToLand>;

describe("pnpm land", () => {
  let root: string;
  let state: State;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "gctp-land-"));
    state = readyToLand();
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin/gh"), FAKE_GH, { mode: 0o755 });
    mkdirSync(join(root, "scripts"));
    for (const file of ["package.json", "scripts/land.mjs"]) {
      cpSync(join(repo, file), join(root, file));
    }
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function start(command: string, args: string[]) {
    const calls = join(root, "calls");
    const stateFile = join(root, "state.json");
    writeFileSync(calls, "");
    writeFileSync(stateFile, JSON.stringify(state));
    const result = spawnSync(command, args, {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
      input: "",
      env: {
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        HOME: process.env.HOME, // corepack finds its pnpm under it
        CALLS: calls,
        STATE: stateFile,
      },
    });
    state = JSON.parse(readFileSync(stateFile, "utf8")) as State;
    const all = readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
    const changes = all.filter((c) => c[0] !== "api" || c[1] === "--method");
    return { ...result, all, changes };
  }

  const land = (...args: string[]) =>
    start(process.execPath, ["scripts/land.mjs", ...args]);
  const landIt = () => land("12", HEAD, TITLE);
  const check = (...args: string[]) => land("--check", ...args);

  it("marks exactly the approved commit, then merges it with a merge commit", () => {
    const { changes, status, stdout } = landIt();
    expect(changes).toEqual([
      [
        ...["api", "--method", "POST", `${API}/statuses/${HEAD}`],
        ...["-f", "state=success", "-f", "context=owner-approval"],
        ...["-f", "description=The owner approved merging PR 12"],
      ],
      [
        ...["pr", "merge", "12", "--repo", "RaimondB/gc-tour-planner"],
        ...["--merge", "--match-head-commit", HEAD],
      ],
    ]);
    expect(state.pr.merged).toBe(true);
    expect(stdout).toContain("PR 12 merged into main");
    expect(status).toBe(0);
  });

  // What makes a PR unfit to land, for both commands.
  const unfit: [string, (s: State) => void, string][] = [
    ["is closed", (s) => (s.pr.state = "closed"), "the PR is closed"],
    ["is a draft", (s) => (s.pr.draft = true), "the PR is a draft"],
    ["goes elsewhere", (s) => (s.pr.base.ref = "other"), "goes to 'other'"],
    ["is behind main", (s) => (s.behind = 2), "2 commit(s) behind main"],
    ["has no build", (s) => s.runs.shift(), "'build' did not run"],
    [
      "has no licence check",
      (s) => s.runs.splice(1, 1),
      "'licenses' did not run",
    ],
    [
      "has a build by another app",
      (s) => (s.runs[0] = run("build", "success", 1)),
      "'build' did not run",
    ],
    [
      "has a skipped build",
      (s) => (s.runs[0] = run("build", "skipped")),
      "'build' was skipped",
    ],
    [
      "has a running build",
      (s) => (s.runs[0] = run("build", null)),
      "'build' has not finished",
    ],
    [
      "has a red build",
      (s) => (s.runs[0] = run("build", "failure")),
      "'build' is not green: failure",
    ],
    [
      "has an older red build next to a green one",
      (s) => s.runs.push(run("build", "cancelled")),
      "'build' is not green: cancelled",
    ],
    [
      "has a red e2e",
      (s) => s.runs.push(run("e2e", "failure")),
      "'e2e' is not green: failure",
    ],
    [
      "has a running e2e",
      (s) => s.runs.push(run("e2e", null)),
      "'e2e' has not finished",
    ],
    [
      "has a workflow without check runs yet",
      (s) => (s.suites[0].status = "queued"),
      "a CI workflow has not finished",
    ],
    [
      "has a workflow that could not start",
      (s) => (s.suites[0].conclusion = "startup_failure"),
      "a CI workflow is not green: startup_failure",
    ],
    [
      "has another red status",
      (s) => s.statuses.push({ context: "other", state: "pending" }),
      "the status 'other' is pending",
    ],
    [
      "has a title that shows differently",
      (s) => (s.pr.title = "fix: a\u202eb"),
      "invisible or control characters",
    ],
  ];

  it.each(unfit)("refuses a PR that %s", (_, change, reason) => {
    change(state);
    const { changes, status, stderr } = land("12", HEAD, state.pr.title);
    expect(stderr).toContain("not merged, nothing changed");
    expect(stderr).toContain(reason);
    expect(changes).toEqual([]);
    expect(status).toBe(1);
  });

  it.each(unfit)("land:check says why a PR %s", (_, change, reason) => {
    change(state);
    const { changes, status, stdout, stderr } = check("12");
    expect(stderr).toContain(reason);
    expect(stdout).not.toContain("pnpm land");
    expect(changes).toEqual([]);
    expect(status).toBe(1);
  });

  it.each([
    ["commit", OTHER, TITLE, `last commit is ${HEAD}`],
    ["title", HEAD, `${TITLE}.`, `title is "${TITLE}"`],
  ])("refuses another %s than the approved one", (_, commit, title, reason) => {
    const { changes, status, stderr } = land("12", commit, title);
    expect(stderr).toContain(reason);
    expect(changes).toEqual([]);
    expect(status).toBe(1);
  });

  const reads = [
    "pulls/12",
    "compare/",
    "/check-runs",
    "/check-suites",
    "/status?",
  ];
  const badAnswers: [string, string | null][] = [
    ["an error", null],
    ["no JSON", "<html>"],
    ["null", "null"],
    ["an empty object", "{}"],
    [
      "only the first page",
      '{"total_count":101,"check_runs":[],"check_suites":[],"statuses":[]}',
    ],
  ];
  it.each(
    reads.flatMap((path) =>
      badAnswers.map(([name, answer]) => [path, name, answer] as const),
    ),
  )("changes nothing when %s gives %s", (path, _, answer) => {
    state.broken = { [path]: answer };
    const { changes, status } = landIt();
    expect(changes).toEqual([]);
    expect(status).toBe(1);
    const checked = check("12");
    expect(checked.stdout).not.toContain("pnpm land");
    expect(checked.status).toBe(1);
  });

  it("doesn't merge when the mark can't be set", () => {
    state.broken = { "/statuses/": null };
    const { changes, status, stderr } = landIt();
    expect(changes).toHaveLength(1);
    expect(stderr).toContain("not merged: setting owner-approval");
    expect(stderr).toContain("HTTP 502");
    expect(status).toBe(1);
  });

  it("says that the commit is marked when the merge fails, and can be run again", () => {
    state.mergeFails = true;
    const failed = landIt();
    expect(failed.stderr).toContain("MARKED BUT NOT MERGED");
    expect(failed.stderr).toContain("base branch policy");
    expect(failed.status).toBe(1);

    state.mergeFails = false;
    state.statuses = [{ context: "owner-approval", state: "success" }];
    expect(landIt().status).toBe(0);
    expect(state.pr.merged).toBe(true);
  });

  it("reports a merge that happened although gh failed", () => {
    state.connectionLost = true;
    const { status, stdout } = landIt();
    expect(stdout).toContain("PR 12 merged into main");
    expect(status).toBe(0);
  });

  it("says so when it can't find out whether the merge happened", () => {
    state.broken = { "pulls/12": null };
    state.breakAfterMerge = true;
    const { status, stderr } = landIt();
    expect(stderr).toContain("whether PR 12 was merged is unknown");
    expect(status).toBe(1);
  });

  it("changes nothing the second time", () => {
    landIt();
    const { changes, status, stdout } = landIt();
    expect(stdout).toContain("already merged. Nothing changed");
    expect(changes).toEqual([]);
    expect(status).toBe(0);
  });

  it("doesn't report another merged commit as done", () => {
    Object.assign(state.pr, { merged: true, state: "closed" });
    const { changes, status, stderr } = land("12", OTHER, TITLE);
    expect(stderr).toContain(`already merged, but with commit ${HEAD}`);
    expect(changes).toEqual([]);
    expect(status).toBe(1);
    expect(check("12").stderr).toContain("already merged");
  });

  it.each([
    [[]],
    [["12"]],
    [["12", HEAD]],
    [["12", HEAD, ""]],
    [["12", HEAD.slice(0, 12), TITLE]],
    [["main", HEAD, TITLE]],
    [["12", HEAD, TITLE, "--admin"]],
    [["--check"]],
    [["--check", "12", HEAD, TITLE]],
  ])("asks GitHub nothing with the arguments %j", (args) => {
    const { all, status, stderr } = land(...args);
    expect(stderr).toContain("usage: pnpm land");
    expect(all).toEqual([]);
    expect(status).toBe(2);
  });

  // The whole way: the line land:check prints, pasted into a shell, through pnpm.
  it.each([
    TITLE,
    `fix: "quoted", 'single' and \\back\\slash`,
    "fix: $(touch pwned) `touch pwned` $HOME ${HOME}",
    "fix: a; touch pwned && b | c > d * ? ~ ! # é ✔",
    "--check",
    "PNPM_ARGS",
  ])("lands a PR with the title %s from the printed command", (title) => {
    state.pr.title = title;
    const checked = start("pnpm", ["land:check", "12"]);
    expect(checked.changes).toEqual([]);
    const command = checked.stdout.trim().split("\n").at(-1) ?? "";
    expect(command).toContain(`pnpm land 12 ${HEAD} '`);

    const landed = start("bash", ["-c", command]);
    expect(landed.stderr).toBe("");
    expect(landed.status).toBe(0);
    expect(state.pr.merged).toBe(true);
    expect(existsSync(join(root, "pwned"))).toBe(false);
  });
});
