// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// `pnpm land` merges what the owner approved and nothing else, so everything
// that differs from it, or that can't be read, must stop it before the first
// change, and a merge that fails must not leave the mark behind. Runs the real
// scripts/land.mjs with a stand-in for gh that keeps GitHub's state in a file
// and refuses calls it doesn't know.

import { spawn, spawnSync } from "node:child_process";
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repo = fileURLToPath(new URL("../../..", import.meta.url));

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const TITLE = "fix(web): keep the plan after a reload";
const API = "repos/RaimondB/gc-tour-planner";
const POLICY =
  "Pull request #12 is not mergeable: the base branch policy prohibits the merge.";
const CONFLICT =
  "Pull request #12 is not mergeable: the merge commit cannot be cleanly created.";

// Like GitHub, it merges only a marked commit that is still the PR's last one,
// and refuses with the same message when the mark is missing.
const STAND_IN = `
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const { CALLS, STATE } = process.env;
module.exports = (args) => {
const call = args.join(" ");
appendFileSync(CALLS, JSON.stringify(args) + "\\n");
const gh = JSON.parse(readFileSync(STATE, "utf8"));
const save = () => writeFileSync(STATE, JSON.stringify(gh));
const policy = "${POLICY}";
const count = (part) => (gh.counts[part] = (gh.counts[part] ?? 0) + 1);

// Holds this call until the test has sent its signal.
if (gh.holdAt && call.includes(gh.holdAt)) {
  writeFileSync(CALLS + ".held", "");
  while (!existsSync(CALLS + ".go")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
}

const inRange = (n, { from = 1, to = Infinity }) => n >= from && n <= to;
let output = "", error;
const broken = gh.broken.find((b) => call.includes(b.call) && inRange(count("broken " + b.call), b));
if (broken) {
  if (broken.answer !== undefined) output = broken.answer;
  if (broken.answer === undefined || broken.exit) error = "HTTP 502";
} else answer();
for (const change of gh.changes) {
  if (call.includes(change.after) && count("change " + change.after) === (change.time ?? 1)) Object.assign(gh.pr, change.pr);
}
save();
return { output, error };

function answer() {
  const api = "${API}/";
  const commit = "api " + api + "commits/" + gh.pr.head.sha;
  const json = (value) => (output = JSON.stringify(value));
  const list = (key, items) => json({ total_count: items.length, [key]: items });
  if (call === "api " + api + "pulls/12") json(gh.pr);
  else if (call === "api " + api + "compare/main..." + gh.pr.head.sha) json({ behind_by: gh.behind, files: gh.files });
  else if (call === commit + "/check-runs?per_page=100") list("check_runs", gh.runs);
  else if (call === commit + "/check-suites?per_page=100") list("check_suites", gh.suites);
  else if (call === commit + "/status?per_page=100") list("statuses", gh.statuses);
  else if (call.startsWith("api graphql -f query=query{") && call.includes("pullRequest(number:12)")) {
    const reviewThreads = { totalCount: gh.threads.length, nodes: gh.threads };
    json({ data: { repository: { pullRequest: { reviewThreads } } } });
  } else if (call.startsWith("api --method POST " + api + "statuses/")) {
    gh.marks[args[3].slice((api + "statuses/").length)] = args[5].slice("state=".length);
    json({});
  } else if (args[0] === "pr" && args[1] === "merge") {
    if (gh.falseSuccess) return;
    if (gh.mergeError) error = gh.mergeError;
    else if (gh.slowMerges-- > 0 || gh.marks[gh.pr.head.sha] !== "success") error = policy;
    else if (args.at(-1) !== gh.pr.head.sha) error = "Head branch was modified";
    else {
      Object.assign(gh.pr, { merged: true, state: "closed" });
      if (gh.connectionLost) error = "connection reset";
    }
  } else error = "the stand-in for gh doesn't know: " + call;
}
};
`;

const GH_COMMAND = `#!/usr/bin/env node
const { output, error } = require("../stand-in.cjs")(process.argv.slice(2));
if (output) console.log(output);
if (error) { console.error(error); process.exitCode = 1; }
`;

// Answers inside the script's own process. Hundreds of real gh processes would
// slow down the tests that run at the same time.
const GH_IN_PROCESS = `
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
childProcess.spawn = (command, args) => {
  if (command !== "gh") throw new Error("unexpected command " + command);
  const { output, error } = require("./stand-in.cjs")(args);
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  child.stdout.end(output);
  child.stderr.end(error);
  const ended = [child.stdout, child.stderr].map((stream) => new Promise((resolve) => stream.on("end", resolve)));
  Promise.all(ended).then(() => child.emit("close", error ? 1 : 0, null));
  return child;
};
require("node:module").syncBuiltinESMExports();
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
  /** What the PR changes. A renamed file also has its old name. */
  files: [{ filename: "docs/a.md" }, { filename: "apps/web/src/a.ts" }] as {
    filename: string;
    status?: string;
    previous_filename?: string;
  }[],
  runs: [
    run("build"),
    run("licenses"),
    run("integration", "skipped"),
    run("CodeQL", "neutral", 57789),
    run("e2e"),
  ],
  suites: [
    { app: { id: 15368 }, status: "completed", conclusion: "success" },
    // Another app's suite that never runs anything, as on the real repository.
    { app: { id: 9426 }, status: "queued", conclusion: null as string | null },
  ],
  statuses: [{ context: "owner-approval", state: "failure" }],
  threads: [{ isResolved: true }],
  /** The marks that were set: commit → state. */
  marks: {} as Record<string, string>,
  counts: {} as Record<string, number>,
  /** Calls that fail, or print `answer` (and fail too with `exit`). */
  broken: [] as {
    call: string;
    answer?: string;
    exit?: boolean;
    from?: number;
    to?: number;
  }[],
  /** What someone else does to the PR right after a call. */
  changes: [] as { after: string; time?: number; pr: object }[],
  mergeError: "",
  /** gh reports a merge that didn't happen. */
  falseSuccess: false,
  slowMerges: 0,
  connectionLost: false,
  holdAt: "",
});
type State = ReturnType<typeof readyToLand>;

describe.concurrent("pnpm land", { timeout: 30_000 }, () => {
  let top: string;
  beforeAll(() => {
    top = mkdtempSync(join(tmpdir(), "gctp-land-"));
    mkdirSync(join(top, "bin"));
    writeFileSync(join(top, "stand-in.cjs"), STAND_IN);
    writeFileSync(join(top, "in-process.cjs"), GH_IN_PROCESS);
    writeFileSync(join(top, "bin/gh"), GH_COMMAND, { mode: 0o755 });
    mkdirSync(join(top, "scripts"));
    for (const file of ["package.json", "scripts/land.mjs"]) {
      cpSync(join(repo, file), join(top, file));
    }
  });
  afterAll(() => rmSync(top, { recursive: true, force: true }));

  async function start(
    state: State,
    command: string,
    args: string[],
    signal?: NodeJS.Signals,
  ) {
    const dir = mkdtempSync(join(top, "run-"));
    const calls = join(dir, "calls");
    const stateFile = join(dir, "state.json");
    writeFileSync(calls, "");
    writeFileSync(stateFile, JSON.stringify(state));
    const child = spawn(command, args, {
      cwd: top,
      detached: true, // its own process group, as a command in a terminal has
      env: {
        PATH: `${join(top, "bin")}:${process.env.PATH}`,
        HOME: process.env.HOME, // corepack finds its pnpm under it
        CALLS: calls,
        STATE: stateFile,
        LAND_RETRY_MS: "0",
      },
    });
    child.stdin.end();
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    // "close" also waits for processes that outlive the command.
    const closed = new Promise<number | null>((resolve) =>
      child.on("close", resolve),
    );
    if (signal) {
      await expect
        .poll(() => existsSync(`${calls}.held`), { timeout: 20_000 })
        .toBe(true);
      process.kill(-child.pid!, signal);
      writeFileSync(`${calls}.go`, "");
    }
    const status = await closed;
    const after = JSON.parse(readFileSync(stateFile, "utf8")) as State;
    const all = readFileSync(calls, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
    const changes = all.filter((c) => c[0] !== "api" || c[1] === "--method");
    const merges = all.filter((c) => c[0] === "pr").length;
    return { status, stdout, stderr, after, all, changes, merges };
  }

  const land = (state: State, ...args: string[]) =>
    start(state, process.execPath, [
      ...["--require", "./in-process.cjs", "scripts/land.mjs"],
      ...args,
    ]);
  const landIt = (state: State) => land(state, "12", HEAD, TITLE);
  const check = (state: State) => land(state, "--check", "12");
  const ready = (change: (state: State) => void = () => {}) => {
    const state = readyToLand();
    change(state);
    return state;
  };

  it("marks exactly the approved commit, then merges it with a merge commit", async () => {
    const { changes, status, stdout, after } = await landIt(ready());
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
    expect(after.pr.merged).toBe(true);
    expect(after.marks).toEqual({ [HEAD]: "success" });
    expect(stdout).toContain("PR 12 merged into main");
    expect(status).toBe(0);
  });

  // What makes a PR unfit to land, for both commands.
  const red = (name: string, conclusion: string | null) => (s: State) =>
    s.runs.push(run(name, conclusion));
  const withoutE2e = (s: State) => {
    s.runs = s.runs.filter((r) => r.name !== "e2e");
  };
  const e2eIs = (conclusion: string, app?: number) => (s: State) => {
    withoutE2e(s);
    s.runs.push(run("e2e", conclusion, app));
  };
  const markdown = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ filename: `docs/${i}.md` }));
  /** A PR with these files, for which the browser tests didn't run. */
  const onlyFiles = (files: State["files"]) => (s: State) => {
    withoutE2e(s);
    s.files = files;
  };
  const titled = (title: string) => (s: State) => (s.pr.title = title);
  const unfit: [string, (s: State) => void, string][] = [
    ["is closed", (s) => (s.pr.state = "closed"), "the PR is closed"],
    ["is a draft", (s) => (s.pr.draft = true), "the PR is a draft"],
    ["goes elsewhere", (s) => (s.pr.base.ref = "other"), "goes to 'other'"],
    ["is behind main", (s) => (s.behind = 2), "2 commit(s) behind main"],
    ["has no build", (s) => s.runs.shift(), "'build' did not run\n"],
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
      "'build' was not done: skipped",
    ],
    [
      "has a neutral build",
      (s) => (s.runs[0] = run("build", "neutral")),
      "'build' was not done: neutral",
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
      red("build", "cancelled"),
      "'build' is not green: cancelled",
    ],
    ["has a red e2e", red("e2e", "failure"), "'e2e' is not green: failure"],
    ["has an e2e that timed out", red("e2e", "timed_out"), "timed_out"],
    ["has an e2e that waits", red("e2e", "action_required"), "action_required"],
    ["has a running e2e", red("e2e", null), "'e2e' has not finished"],
    [
      "has code but no e2e",
      withoutE2e,
      "'e2e' did not run (how to start it: docs/sdlc/testing.md)\n",
    ],
    ["has a skipped e2e", e2eIs("skipped"), "'e2e' was not done: skipped"],
    ["has a neutral e2e", e2eIs("neutral"), "'e2e' was not done: neutral"],
    ["has an e2e by another app", e2eIs("success", 1), "'e2e' did not run"],
    [
      "has Markdown and one other file, but no e2e",
      onlyFiles([...markdown(2), { filename: "docs/a.md.ts" }]),
      "'e2e' did not run",
    ],
    [
      "renames code to Markdown, without e2e",
      onlyFiles([
        {
          filename: "docs/a.md",
          status: "renamed",
          previous_filename: "scripts/a.sh",
        },
      ]),
      "'e2e' did not run",
    ],
    [
      "has as many Markdown files as GitHub lists at most, without e2e",
      onlyFiles(markdown(300)),
      "'e2e' did not run",
    ],
    ["has no files and no e2e", onlyFiles([]), "'e2e' did not run"],
    [
      "has only Markdown and a red e2e",
      (s) => {
        s.files = markdown(1);
        e2eIs("failure")(s);
      },
      "'e2e' is not green: failure",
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
    ...["pending", "failure", "error"].map(
      (state): [string, (s: State) => void, string] => [
        `has a status that is ${state}`,
        (s) => s.statuses.push({ context: "other", state }),
        `the status 'other' is ${state}`,
      ],
    ),
    [
      "has an open review conversation",
      (s) => s.threads.push({ isResolved: false }),
      "1 review conversation(s) not resolved",
    ],
    ...[
      "202e",
      "200b",
      "2028",
      "2029",
      "3164",
      "2800",
      "034f",
      "000a",
      "ffa0",
    ].map((code): [string, (s: State) => void, string] => [
      `has U+${code} in the title`,
      titled(`fix: a${String.fromCharCode(parseInt(code, 16))}b`),
      "invisible or control characters",
    ]),
  ];

  it.each(unfit)("refuses a PR that %s", async (_, change, reason) => {
    const state = ready(change);
    const landed = await land(state, "12", HEAD, state.pr.title);
    expect(landed.stderr).toContain("not merged, nothing changed");
    expect(landed.stderr).toContain(reason);
    expect(landed.changes).toEqual([]);
    expect(landed.status).toBe(1);

    const checked = await check(state);
    expect(checked.stderr).toContain(reason);
    expect(checked.stdout).not.toContain("pnpm land");
    expect(checked.changes).toEqual([]);
    expect(checked.status).toBe(1);
  });

  it.each<[string, State["files"]]>([
    ["one Markdown file", markdown(1)],
    ["299 Markdown files", markdown(299)],
    [
      "a renamed Markdown file",
      [
        {
          filename: "docs/b.md",
          status: "renamed",
          previous_filename: "docs/a.md",
        },
      ],
    ],
  ])("lands a PR with only %s without e2e", async (_, files) => {
    const state = ready(onlyFiles(files));
    expect((await check(state)).status).toBe(0);
    const landed = await landIt(state);
    expect(landed.after.pr.merged).toBe(true);
    expect(landed.status).toBe(0);
  });

  // Otherwise a PR could wait for browser tests that never start, or a PR that
  // does run them could land before they are there.
  it("lets e2e be missing exactly when the workflow doesn't start it", () => {
    const workflow = readFileSync(
      join(repo, ".github/workflows/e2e.yml"),
      "utf8",
    );
    const start = /^on:\n((?:[ #].*\n|\n)*)/m.exec(workflow)?.[1] ?? "";
    const lines = start.split("\n").filter((l) => !/^\s*(#|$)/.test(l));
    expect(lines).toEqual([
      "  pull_request:",
      "    branches: [main]",
      '    paths-ignore: ["**/*.md"]',
      "  workflow_dispatch:",
    ]);
  });

  // The check land.mjs asks for is a job of its own, after the parts that run the
  // tests. It must be there whatever happened to them, and green only when all of
  // them passed.
  it("gives e2e its result from every part of the browser tests", () => {
    const workflow = readFileSync(
      join(repo, ".github/workflows/e2e.yml"),
      "utf8",
    );
    const [parts = "", last = "", ...more] = workflow
      .slice(workflow.search(/^jobs:$/m))
      .split(/^(?=  [\w-]+:$)/m)
      .slice(1);
    expect(more).toEqual([]);
    expect(parts).toMatch(/^  browser-tests:\n/);
    // Either would let a part that didn't run or failed count as passed.
    expect(parts).not.toMatch(/^    (name|if):/m);
    expect(parts).not.toContain("continue-on-error");
    // Together they run every test: parts 1 to n, each its own share of n.
    const numbers =
      /^      matrix:\n {8}part: \[(.*)\]\n(?! {8})/m.exec(parts)?.[1] ?? "";
    const n = numbers.split(",").length;
    expect(numbers).toBe(Array.from({ length: n }, (_, i) => i + 1).join(", "));
    // A step of only this line, so without a condition.
    expect(parts.match(/^.*test:e2e.*\n.*\n/gm)).toEqual([
      "      - run: pnpm --filter @gctp/web test:e2e --shard=${{ matrix.part }}/${{ strategy.job-total }}\n\n",
    ]);

    expect(last.match(/\bif:/g)).toHaveLength(1);
    expect(last.split("\n").slice(0, 3)).toEqual([
      "  e2e:",
      "    needs: browser-tests",
      "    if: always()",
    ]);
    expect(last).not.toMatch(/^    (name|strategy):/m);
    expect(last).not.toContain("continue-on-error");
    expect(last).toContain("RESULT: ${{ needs.browser-tests.result }}\n");
    const script = /^        run: \|\n((?: {10}.*\n)+)/m.exec(last)?.[1] ?? "";
    // As GitHub runs it, with every result a job can have.
    const passes = (RESULT: string) =>
      spawnSync("bash", ["-e", "-c", script], {
        env: { ...process.env, RESULT },
      }).status === 0;
    expect(
      ["success", "failure", "cancelled", "skipped", ""].filter(passes),
    ).toEqual(["success"]);
  });

  it.each([
    ["commit", OTHER, TITLE, `last commit is ${HEAD}`],
    ["title", HEAD, `${TITLE}.`, `title is "${TITLE}"`],
    ["case in the title", HEAD, TITLE.toUpperCase(), `title is "${TITLE}"`],
    ["space in the title", HEAD, ` ${TITLE}`, `title is "${TITLE}"`],
  ])(
    "refuses another %s than the approved one",
    async (_, commit, title, reason) => {
      const run = await land(ready(), "12", commit, title);
      expect(run.stderr).toContain(reason);
      expect(run.changes).toEqual([]);
      expect(run.status).toBe(1);
    },
  );

  // One bad answer for each kind of read.
  const good = readyToLand();
  const page = (key: string, item: unknown) =>
    JSON.stringify({ total_count: 1, [key]: [item] });
  const threads = (value: unknown) =>
    JSON.stringify({
      data: { repository: { pullRequest: { reviewThreads: value } } },
    });
  const reads = [
    "pulls/12",
    "compare/",
    "/check-runs",
    "/check-suites",
    "/status?",
    "graphql",
  ];
  const badAnswers: [string, string, { answer?: string; exit?: boolean }][] = [
    ...reads.flatMap((path): typeof badAnswers => [
      [path, "an error", {}],
      [path, "no JSON", { answer: "<html>" }],
      [path, "null", { answer: "null" }],
      [path, "an empty object", { answer: "{}" }],
      [
        path,
        "only the first page",
        {
          answer:
            '{"total_count":101,"check_runs":[],"check_suites":[],"statuses":[]}',
        },
      ],
    ]),
    [
      "pulls/12",
      "a good answer but fails",
      { answer: JSON.stringify(good.pr), exit: true },
    ],
    [
      "compare/",
      "a good answer but fails",
      {
        answer: JSON.stringify({ behind_by: 0, files: good.files }),
        exit: true,
      },
    ],
    ...[
      ["no list of files", undefined],
      ["files that are no list", { filename: "a.md" }],
      ["a null file", [null]],
      ["a file without a name", [{ filename: "a.md" }, {}]],
      ["a file with an empty name", [{ filename: "" }]],
      [
        "an old name that is no text",
        [{ filename: "a.md", previous_filename: null }],
      ],
      [
        "a renamed file without its old name",
        [{ filename: "a.md", status: "renamed" }],
      ],
    ].map(([what, files]): (typeof badAnswers)[number] => [
      "compare/",
      what as string,
      { answer: JSON.stringify({ behind_by: 0, files }) },
    ]),
    [
      "pulls/12",
      "another PR",
      { answer: JSON.stringify({ ...good.pr, number: 13 }) },
    ],
    ...["draft", "merged", "title", "state", "base", "head"].map(
      (field): (typeof badAnswers)[number] => [
        "pulls/12",
        `no ${field}`,
        { answer: JSON.stringify({ ...good.pr, [field]: undefined }) },
      ],
    ),
    ["/check-runs", "a null item", { answer: page("check_runs", null) }],
    [
      "/check-runs",
      "an item without app",
      { answer: page("check_runs", { ...run("build"), app: null }) },
    ],
    [
      "/check-runs",
      "a finished item without a conclusion",
      { answer: page("check_runs", { ...run("e2e"), conclusion: null }) },
    ],
    ["/check-suites", "a null item", { answer: page("check_suites", null) }],
    ["/check-suites", "an empty item", { answer: page("check_suites", {}) }],
    ["/status?", "a null item", { answer: page("statuses", null) }],
    ["/status?", "an empty item", { answer: page("statuses", {}) }],
    ["graphql", "no PR", { answer: '{"data":{"repository":null}}' }],
    [
      "graphql",
      "only the first page of conversations",
      { answer: threads({ totalCount: 101, nodes: [{ isResolved: true }] }) },
    ],
    [
      "graphql",
      "a null conversation",
      { answer: threads({ totalCount: 1, nodes: [null] }) },
    ],
  ];
  it.each(badAnswers)(
    "changes nothing when %s gives %s",
    async (call, _, bad) => {
      const state = ready((s) => s.broken.push({ call, ...bad }));
      const landed = await landIt(state);
      expect(landed.changes).toEqual([]);
      // A message for the owner, not a stack trace.
      expect(landed.stderr).toMatch(/^✘ .*GitHub/);
      expect(landed.stderr).not.toContain("land.mjs:");
      expect(landed.status).toBe(1);
      const checked = await check(state);
      expect(checked.stdout).not.toContain("pnpm land");
      expect(checked.status).toBe(1);
    },
  );

  it.each<[string, object, string]>([
    ["title", { title: "other" }, 'title is "other"'],
    ["base", { base: { ref: "other" } }, "goes to 'other'"],
    ["last commit", { head: { sha: OTHER } }, `last commit is ${OTHER}`],
    ["draft state", { draft: true }, "the PR is a draft"],
    [
      "state, merged by someone else",
      { merged: true, state: "closed" },
      "someone else merged it",
    ],
  ])(
    "changes nothing when the %s changes during the checks",
    async (_, pr, reason) => {
      const run = await landIt(
        ready((s) => s.changes.push({ after: "graphql", pr })),
      );
      expect(run.stderr).toContain("nothing changed");
      expect(run.stderr).toContain(reason);
      expect(run.changes).toEqual([]);
      expect(run.status).toBe(1);
    },
  );

  it.each<[string, object, string]>([
    ["with another title", { title: "other" }, 'title is "other"'],
    ["into another branch", { base: { ref: "other" } }, "goes to 'other'"],
    [
      "at a newer commit by someone else",
      { head: { sha: OTHER }, merged: true, state: "closed" },
      `last commit is ${OTHER}`,
    ],
  ])("doesn't report success for a PR merged %s", async (_, pr, reason) => {
    const run = await landIt(
      ready((s) => s.changes.push({ after: "state=success", pr })),
    );
    expect(run.after.pr.merged).toBe(true);
    expect(run.stderr).toContain("IS MERGED, but not as approved");
    expect(run.stderr).toContain(reason);
    expect(run.after.marks).toEqual({ [HEAD]: "success" });
    expect(run.status).toBe(1);
  });

  it("takes the mark back when setting it seems to fail", async () => {
    const run = await landIt(
      ready((s) => s.broken.push({ call: "state=success" })),
    );
    expect(run.merges).toBe(0);
    expect(run.after.marks).toEqual({ [HEAD]: "failure" });
    expect(run.stderr).toContain("PR 12 not merged. owner-approval taken back");
    expect(run.stderr).toContain("HTTP 502");
    expect(run.status).toBe(1);
  });

  it("takes the mark back when the merge fails, and can be run again", async () => {
    const failed = await landIt(ready((s) => (s.mergeError = CONFLICT)));
    expect(failed.stderr).toContain(
      "PR 12 not merged. owner-approval taken back",
    );
    expect(failed.stderr).toContain(CONFLICT);
    expect(failed.merges).toBe(1);
    expect(failed.after.marks).toEqual({ [HEAD]: "failure" });
    expect(failed.status).toBe(1);

    const again = await landIt({ ...failed.after, mergeError: "" });
    expect(again.after.pr.merged).toBe(true);
    expect(again.status).toBe(0);
  });

  it("says so when the mark can't be taken back", async () => {
    const run = await landIt(
      ready((s) => {
        s.mergeError = CONFLICT;
        s.broken.push({ call: "state=failure" });
      }),
    );
    expect(run.after.marks).toEqual({ [HEAD]: "success" });
    expect(run.stderr).toContain(CONFLICT);
    expect(run.stderr).toContain("MAY STILL HAVE owner-approval");
    expect(run.stderr).toContain("HTTP 502");
    expect(run.status).toBe(1);
  });

  it("tries again while GitHub doesn't see the mark yet", async () => {
    const run = await landIt(ready((s) => (s.slowMerges = 2)));
    expect(run.merges).toBe(3);
    expect(run.after.pr.merged).toBe(true);
    expect(run.status).toBe(0);
  });

  it("gives up after four tries", async () => {
    const run = await landIt(ready((s) => (s.slowMerges = 100)));
    expect(run.merges).toBe(4);
    expect(run.stderr).toContain("base branch policy prohibits the merge");
    expect(run.after.marks).toEqual({ [HEAD]: "failure" });
    expect(run.status).toBe(1);
  });

  it("doesn't try again when the PR changed in the meantime", async () => {
    const run = await landIt(
      ready((s) => {
        s.slowMerges = 1;
        s.changes.push({ after: "pr merge", pr: { title: "other" } });
      }),
    );
    expect(run.merges).toBe(1);
    expect(run.stderr).toContain('title is "other"');
    expect(run.after.marks).toEqual({ [HEAD]: "failure" });
    expect(run.status).toBe(1);
  });

  it("reports a merge that happened although gh failed", async () => {
    const run = await landIt(ready((s) => (s.connectionLost = true)));
    expect(run.stdout).toContain("PR 12 merged into main");
    expect(run.after.marks).toEqual({ [HEAD]: "success" });
    expect(run.status).toBe(0);
  });

  it("leaves the mark alone when it can't find out whether the merge happened", async () => {
    // The third time the PR is read is after the merge.
    const run = await landIt(
      ready((s) => s.broken.push({ call: "pulls/12", from: 3 })),
    );
    expect(run.stderr).toContain("UNKNOWN whether PR 12 was merged");
    expect(run.stderr).toContain("may still have owner-approval");
    expect(run.after.marks).toEqual({ [HEAD]: "success" });
    expect(run.status).toBe(1);
  });

  it("reads the PR again when GitHub doesn't answer after the merge", async () => {
    const run = await landIt(
      ready((s) => s.broken.push({ call: "pulls/12", from: 3, to: 4 })),
    );
    expect(run.stdout).toContain("PR 12 merged into main");
    expect(run.status).toBe(0);
  });

  it.each([
    ["not mergeable", CONFLICT, 1],
    ["the base branch policy", POLICY, 1],
    ["a GitHub error", "GraphQL: Head branch was modified (mergePR)", 1],
  ])(
    "takes the mark back after a refusal by %s, also when the PR can't be read",
    async (_, mergeError, merges) => {
      const run = await landIt(
        ready((s) => {
          s.mergeError = mergeError;
          s.broken.push({ call: "pulls/12", from: 3 });
        }),
      );
      expect(run.merges).toBe(merges);
      expect(run.stderr).toContain(
        "PR 12 not merged. owner-approval taken back",
      );
      expect(run.stderr).toContain("could not be read afterwards");
      expect(run.after.marks).toEqual({ [HEAD]: "failure" });
      expect(run.status).toBe(1);
    },
  );

  it.each([
    ["connection reset by peer"],
    ["gh ended with SIGTERM"],
    ["HTTP 502: Bad Gateway"],
    ["GraphQL: Something went wrong while executing your query."],
  ])("doesn't claim that nothing was merged after '%s'", async (mergeError) => {
    const lost = ready((s) => (s.mergeError = mergeError));
    const run = await landIt(lost);
    expect(run.stderr).toContain(
      "GitHub doesn't show PR 12 as merged yet; check the PR",
    );
    expect(run.stderr).toContain(mergeError);
    expect(run.stderr).not.toContain("not merged");
    expect(run.after.marks).toEqual({ [HEAD]: "failure" });
    expect(run.status).toBe(1);

    lost.broken.push({ call: "pulls/12", from: 3 });
    const unread = await landIt(lost);
    expect(unread.stderr).toContain("UNKNOWN whether PR 12 was merged");
    expect(unread.after.marks).toEqual({ [HEAD]: "success" });
    expect(unread.status).toBe(1);
  });

  it("doesn't believe gh when it reports a merge that didn't happen", async () => {
    const run = await landIt(ready((s) => (s.falseSuccess = true)));
    expect(run.merges).toBe(1);
    expect(run.stdout).not.toContain("merged into main");
    expect(run.stderr).toContain("doesn't show PR 12 as merged yet");
    expect(run.after.marks).toEqual({ [HEAD]: "failure" });
    expect(run.status).toBe(1);
  });

  it("changes nothing the second time", async () => {
    const first = await landIt(ready());
    const second = await landIt(first.after);
    expect(second.stdout).toContain("already merged. Nothing changed");
    expect(second.changes).toEqual([]);
    expect(second.status).toBe(0);
    expect((await check(first.after)).stderr).toContain("already merged");
  });

  it.each([
    ["commit", OTHER, TITLE, "main"],
    ["title", HEAD, "other", "main"],
    ["base", HEAD, TITLE, "other"],
  ])(
    "doesn't report a PR merged with another %s as done",
    async (_, commit, title, ref) => {
      const state = ready((s) =>
        Object.assign(s.pr, { merged: true, state: "closed", base: { ref } }),
      );
      const run = await land(state, "12", commit, title);
      expect(run.stderr).toContain("already merged, but not as given");
      expect(run.changes).toEqual([]);
      expect(run.status).toBe(1);
    },
  );

  // A signal goes to the whole process group, as Ctrl-C and a stopped task do.
  // The call in progress is let through first.
  const signals = ["SIGINT", "SIGTERM"] as const;
  const starts = [
    ["pnpm", ["land", "12", HEAD, TITLE]],
    [process.execPath, ["scripts/land.mjs", "12", HEAD, TITLE]],
  ] as const;
  const interrupts = signals.flatMap((signal) =>
    starts.map(
      ([command, args]) =>
        [signal, command === "pnpm" ? "pnpm" : "node", command, args] as const,
    ),
  );

  it.each(interrupts)(
    "changes nothing after %s during the checks (%s)",
    async (signal, _, command, args) => {
      const state = ready((s) => (s.holdAt = "/check-runs"));
      const run = await start(state, command, [...args], signal);
      expect(run.stderr).toContain("nothing changed:\n  - interrupted");
      expect(run.changes).toEqual([]);
      expect(run.status).not.toBe(0);
    },
  );

  it.each(interrupts)(
    "takes the mark back after %s while setting it (%s)",
    async (signal, _, command, args) => {
      const state = ready((s) => (s.holdAt = "state=success"));
      const run = await start(state, command, [...args], signal);
      expect(run.stderr).toContain("taken back");
      expect(run.stderr).toContain("interrupted");
      expect(run.after.marks).toEqual({ [HEAD]: "failure" });
      expect(run.merges).toBe(0);
      expect(run.status).not.toBe(0);
    },
  );

  it.each(interrupts)(
    "finishes and reports the merge after %s during it (%s)",
    async (signal, _, command, args) => {
      const state = ready((s) => (s.holdAt = "pr merge"));
      const run = await start(state, command, [...args], signal);
      expect(run.after.pr.merged).toBe(true);
      expect(run.stdout).toContain("PR 12 merged into main");
      expect(run.status).toBe(0);
    },
  );

  it.each(interrupts)(
    "still takes the mark back after %s while doing so (%s)",
    async (signal, _, command, args) => {
      const state = ready((s) => {
        s.mergeError = CONFLICT;
        s.holdAt = "state=failure";
      });
      const run = await start(state, command, [...args], signal);
      expect(run.stderr).toContain("taken back");
      expect(run.after.marks).toEqual({ [HEAD]: "failure" });
      expect(run.status).not.toBe(0);
    },
  );

  it.each([
    [[]],
    [["12"]],
    [["12", HEAD]],
    [["12", HEAD, ""]],
    [["12", HEAD.slice(0, 12), TITLE]],
    [["12", HEAD.toUpperCase(), TITLE]],
    [["main", HEAD, TITLE]],
    [["#12", HEAD, TITLE]],
    [["012", HEAD, TITLE]],
    [["https://github.com/RaimondB/gc-tour-planner/pull/12", HEAD, TITLE]],
    [["12", HEAD, TITLE, "--admin"]],
    [["--check"]],
    [["--check", "#12"]],
    [["--check", "012"]],
    [["--check", "12", HEAD, TITLE]],
  ])("asks GitHub nothing with the arguments %j", async (args) => {
    const { all, status, stderr } = await land(ready(), ...args);
    expect(stderr).toContain("usage: pnpm land");
    expect(all).toEqual([]);
    expect(status).toBe(2);
  });

  // The whole way: the line land:check prints, pasted into a shell, through pnpm.
  it.each([
    TITLE,
    `fix: "quoted", 'single' and \\back\\slash`,
    "fix: $(touch pwned) `touch pwned` $HOME ${HOME}",
    "fix: a; touch pwned && b | c > d * ? ~ ! # é ✔️",
    "--check",
    "PNPM_ARGS",
  ])("lands a PR with the title %s from the printed command", async (title) => {
    const state = ready(titled(title));
    const checked = await start(state, "pnpm", ["land:check", "12"]);
    expect(checked.changes).toEqual([]);
    const command = checked.stdout.trim().split("\n").at(-1) ?? "";
    expect(command).toContain(`pnpm land 12 ${HEAD} '`);

    const landed = await start(state, "bash", ["-c", command]);
    expect(landed.stderr).toBe("");
    expect(landed.status).toBe(0);
    expect(landed.after.pr.merged).toBe(true);
    expect(existsSync(join(top, "pwned"))).toBe(false);
  });
});
