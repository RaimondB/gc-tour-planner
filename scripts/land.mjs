// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The only way a PR lands on main (docs/sdlc/branching-and-prs.md, Merge policy):
//
//   pnpm land:check <pr>                         read-only: may it land, and with which command
//   pnpm land <pr> <full commit> '<PR title>'    marks that commit owner-approved and merges it
//
// The owner approves the `pnpm land` command by its arguments, so it does
// nothing unless they are exactly what GitHub has. When the merge doesn't
// happen it takes the mark back: a marked commit could be merged unasked.
// Exit codes: 0 done (or, for the check, ready), 1 refused or failed, 2 usage.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const OWNER = "RaimondB";
const NAME = "gc-tour-planner";
const REPO = `${OWNER}/${NAME}`;
const MARK = "owner-approval";
const REQUIRED = ["build", "licenses"];
// Also required, unless only Markdown changes: then its workflow doesn't start.
const E2E = "e2e";
const MAX_FILES = 300; // GitHub lists no more, so a list this long can be cut off
const ACTIONS_APP = 15368; // GitHub Actions; another app can't stand in for our CI
const GREEN = ["success", "neutral", "skipped"]; // what GitHub counts as passed

// GitHub can take a moment to see the new mark, and refuses the merge until then.
const MERGE_ATTEMPTS = 4;
const RETRY_MS = Number(process.env.LAND_RETRY_MS ?? 2000); // the tests set 0
const NOT_YET = /base branch policy prohibits the merge/;
// GitHub's or gh's own no. Any other error, such as a lost connection, leaves
// open whether the merge happened.
const REFUSED = /not mergeable|HTTP 4\d\d|GraphQL: (?!Something went wrong)/;

// Characters that don't show, or change the order in which others show.
const INVISIBLE =
  /[\p{C}\p{Zl}\p{Zp}\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0]/u;

class Stop extends Error {}
const stop = (message) => {
  throw new Stop(message);
};

// An interrupt never ends the run halfway: it is acted on between two calls.
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => (interrupted = true));
}
// A closed terminal or pipe must not end it either.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", () => {});
}

/** Runs gh in its own process group, where an interrupt of ours doesn't reach it. */
function gh(...args) {
  return new Promise((resolve) => {
    const child = spawn("gh", args, {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_HOST: "github.com" },
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (data) => (out += data));
    child.stderr.setEncoding("utf8").on("data", (data) => (err += data));
    child.on("error", (e) => resolve({ ok: false, out, error: e.message }));
    child.on("close", (code, signal) =>
      resolve({
        ok: code === 0,
        out,
        error: err.trim() || `gh ended with ${signal ?? `exit code ${code}`}`,
      }),
    );
  });
}

/** One GitHub answer. Anything but valid JSON with a zero exit stops the run. */
async function api(what, ...args) {
  const { ok, out, error } = await gh("api", ...args);
  if (!ok) stop(`GitHub could not be asked for ${what}: ${error}`);
  try {
    return JSON.parse(out);
  } catch {
    return unexpected(what);
  }
}
const unexpected = (what) => stop(`unexpected answer from GitHub for ${what}`);
const isText = (value) => typeof value === "string" && value !== "";

/** A complete list. A second page would hide checks, so it is refused. */
async function list(path, key, valid) {
  const answer = await api(path, `repos/${REPO}/${path}?per_page=100`);
  const items = answer?.[key];
  if (!Array.isArray(items) || answer.total_count !== items.length) {
    stop(`incomplete answer from GitHub for ${path}`);
  }
  if (!items.every((item) => item && valid(item))) unexpected(path);
  return items;
}

const validCheck = (check) =>
  isText(check.status) &&
  (check.status !== "completed" || isText(check.conclusion)) &&
  Number.isInteger(check.app?.id);

async function readPr(number) {
  const what = `PR ${number}`;
  const pr = await api(what, `repos/${REPO}/pulls/${number}`);
  const found = {
    title: pr?.title,
    state: pr?.state,
    draft: pr?.draft,
    merged: pr?.merged,
    base: pr?.base?.ref,
    head: pr?.head?.sha,
  };
  const valid =
    String(pr?.number) === number &&
    [found.title, found.state, found.base].every(isText) &&
    [found.draft, found.merged].every((v) => typeof v === "boolean") &&
    /^[0-9a-f]{40}$/.test(found.head);
  if (!valid) unexpected(what);
  return found;
}

/** Why this PR can't land, whatever its checks say. */
function prProblems(pr) {
  const problems = [];
  if (pr.state !== "open") problems.push("the PR is closed");
  if (pr.draft) problems.push("the PR is a draft");
  if (pr.base !== "main")
    problems.push(`the PR goes to '${pr.base}', not main`);
  // They would make the line the owner approves misleading.
  if (INVISIBLE.test(pr.title)) {
    problems.push("the title has invisible or control characters");
  }
  return problems;
}

/** How this PR differs from what the owner approved. */
function differences(pr, commit, title) {
  const problems = [];
  if (pr.head !== commit) problems.push(`the PR's last commit is ${pr.head}`);
  if (pr.title !== title) {
    problems.push(`the PR's title is ${JSON.stringify(pr.title)}`);
  }
  if (pr.base !== "main")
    problems.push(`the PR goes to '${pr.base}', not main`);
  return problems;
}

const validFile = (file) =>
  isText(file?.filename) &&
  (file.previous_filename === undefined
    ? file.status !== "renamed"
    : isText(file.previous_filename));

/** Whether all these files, also under their old names, surely are Markdown. */
const onlyMarkdown = (files) =>
  files.length > 0 &&
  files.length < MAX_FILES &&
  files.every((file) =>
    [file.filename, file.previous_filename ?? file.filename].every((name) =>
      name.endsWith(".md"),
    ),
  );

/** Why this commit can't land: behind main, or a check that isn't green. */
async function commitProblems(commit) {
  const problems = [];
  const compared = await api("main", `repos/${REPO}/compare/main...${commit}`);
  const behind = compared?.behind_by;
  if (!Number.isInteger(behind)) unexpected("main");
  if (behind !== 0)
    problems.push(`the branch is ${behind} commit(s) behind main`);
  const { files } = compared;
  if (!Array.isArray(files) || !files.every(validFile)) unexpected("main");
  const required = onlyMarkdown(files) ? REQUIRED : [...REQUIRED, E2E];

  const runs = await list(
    `commits/${commit}/check-runs`,
    "check_runs",
    (run) => isText(run.name) && validCheck(run),
  );
  for (const name of required) {
    const own = runs.filter((r) => r.name === name && r.app.id === ACTIONS_APP);
    if (own.length === 0) {
      const hint =
        name === E2E ? " (how to start it: docs/sdlc/testing.md)" : "";
      problems.push(`the check '${name}' did not run${hint}`);
    }
    // Skipped and neutral count as passed on GitHub, but then nothing was proved.
    for (const { conclusion } of own) {
      if (conclusion === "skipped" || conclusion === "neutral") {
        problems.push(`the check '${name}' was not done: ${conclusion}`);
      }
    }
  }
  for (const run of runs) {
    if (run.status !== "completed") {
      problems.push(`the check '${run.name}' has not finished`);
    } else if (!GREEN.includes(run.conclusion)) {
      problems.push(`the check '${run.name}' is not green: ${run.conclusion}`);
    }
  }

  // A workflow can be waiting, or fail to start, before it has any check run.
  // Suites of other apps can stay queued forever without running anything.
  const suites = await list(
    `commits/${commit}/check-suites`,
    "check_suites",
    validCheck,
  );
  for (const suite of suites.filter((s) => s.app.id === ACTIONS_APP)) {
    if (suite.status !== "completed") {
      problems.push("a CI workflow has not finished");
    } else if (!GREEN.includes(suite.conclusion)) {
      problems.push(`a CI workflow is not green: ${suite.conclusion}`);
    }
  }

  const statuses = await list(
    `commits/${commit}/status`,
    "statuses",
    (status) => isText(status.context) && isText(status.state),
  );
  for (const status of statuses) {
    if (status.context !== MARK && status.state !== "success") {
      problems.push(`the status '${status.context}' is ${status.state}`);
    }
  }
  return problems;
}

/** GitHub refuses a merge with open review conversations, after the mark. */
async function conversationProblems(number) {
  const query =
    `query{repository(owner:"${OWNER}",name:"${NAME}"){pullRequest(number:${number})` +
    `{reviewThreads(first:100){totalCount nodes{isResolved}}}}}`;
  const what = "the review conversations";
  const answer = await api(what, "graphql", "-f", `query=${query}`);
  const threads = answer?.data?.repository?.pullRequest?.reviewThreads;
  const nodes = threads?.nodes;
  if (
    !Array.isArray(nodes) ||
    threads.totalCount !== nodes.length ||
    !nodes.every((node) => typeof node?.isResolved === "boolean")
  ) {
    stop(`incomplete answer from GitHub for ${what}`);
  }
  const open = nodes.filter((node) => !node.isResolved).length;
  return open > 0 ? [`${open} review conversation(s) not resolved`] : [];
}

const lines = (problems) =>
  [...new Set(problems)].map((p) => `\n  - ${p}`).join("");
const shellQuote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

async function check(number) {
  const pr = await readPr(number);
  if (pr.merged) stop(`PR ${number} is already merged`);
  const problems = [
    ...prProblems(pr),
    ...(await commitProblems(pr.head)),
    ...(await conversationProblems(number)),
  ];
  if (problems.length > 0) {
    stop(`PR ${number} can't land yet:${lines(problems)}`);
  }
  console.log(
    `✔ PR ${number} can land. The command, for the owner to approve:\n`,
  );
  console.log(`pnpm land ${number} ${pr.head} ${shellQuote(pr.title)}`);
}

const setMark = (commit, state, description) =>
  gh(
    ...["api", "--method", "POST", `repos/${REPO}/statuses/${commit}`],
    ...["-f", `state=${state}`, "-f", `context=${MARK}`],
    ...["-f", `description=${description}`],
  );

/** The PR after a change, or the error when GitHub doesn't answer three times. */
async function readPrAgain(number) {
  for (let attempt = 1; ; attempt++) {
    try {
      return { pr: await readPr(number) };
    } catch (error) {
      if (attempt === 3) return { error: error.message };
      await sleep(RETRY_MS);
    }
  }
}

/**
 * Sets the mark and merges. Returns nothing when gh says it worked, or why not
 * and whether it is sure that nothing was merged. What really happened is for
 * the caller to find out.
 */
async function markAndMerge(number, commit, title) {
  const mark = await setMark(
    ...[commit, "success", `The owner approved merging PR ${number}`],
  );
  if (!mark.ok) {
    return { reason: `setting ${MARK} failed: ${mark.error}`, sure: true };
  }
  console.log(`✔ ${MARK} set on ${commit}`);

  for (let attempt = 1; ; attempt++) {
    if (interrupted) return { reason: "interrupted", sure: true };
    const merge = await gh(
      ...["pr", "merge", number, "--repo", REPO],
      ...["--merge", "--match-head-commit", commit],
    );
    if (merge.ok) return undefined;
    const failure = { reason: merge.error, sure: REFUSED.test(merge.error) };
    if (attempt === MERGE_ATTEMPTS || !NOT_YET.test(merge.error)) {
      return failure;
    }
    await sleep(RETRY_MS);
    const { pr } = await readPrAgain(number);
    if (!pr || pr.merged) return failure;
    const problems = [...prProblems(pr), ...differences(pr, commit, title)];
    if (problems.length > 0) {
      return { reason: `the PR changed:${lines(problems)}`, sure: true };
    }
  }
}

async function land(number, commit, title) {
  const pr = await readPr(number);
  if (pr.merged) {
    const problems = differences(pr, commit, title);
    if (problems.length > 0) {
      stop(
        `PR ${number} is already merged, but not as given:${lines(problems)}`,
      );
    }
    console.log(`✔ PR ${number} is already merged. Nothing changed.`);
    return;
  }

  const refuse = (problems) => {
    if (interrupted) problems.push("interrupted");
    if (problems.length > 0) {
      stop(`PR ${number} not merged, nothing changed:${lines(problems)}`);
    }
  };
  refuse([...prProblems(pr), ...differences(pr, commit, title)]);
  refuse([
    ...(await commitProblems(commit)),
    ...(await conversationProblems(number)),
  ]);
  // The checks took a while, so look once more just before the first change.
  const now = await readPr(number);
  refuse([
    ...(now.merged ? ["someone else merged it just now"] : []),
    ...prProblems(now),
    ...differences(now, commit, title),
  ]);

  const failure = await markAndMerge(number, commit, title);

  // Ask GitHub instead of trusting the exit code: a lost connection can hide a
  // merge that did happen.
  const { pr: after, error } = await readPrAgain(number);
  if (!after && !failure?.sure) {
    stop(
      `UNKNOWN whether PR ${number} was merged: ${error}\n` +
        (failure ? `Before that: ${failure.reason}\n` : "") +
        `${commit} may still have ${MARK}. Look at the PR on GitHub. If it is ` +
        `still open, run the same line again.`,
    );
  }
  if (after?.merged) {
    const problems = differences(after, commit, title);
    if (problems.length > 0) {
      stop(`PR ${number} IS MERGED, but not as approved:${lines(problems)}`);
    }
    console.log(`✔ PR ${number} merged into main with a merge commit`);
    return;
  }

  // Without a clear refusal the merge may still be on its way.
  const result = failure?.sure
    ? `PR ${number} not merged`
    : `GitHub doesn't show PR ${number} as merged yet; check the PR`;
  const reason =
    (failure?.reason ?? "gh reported a merge") +
    (after ? "" : `\nThe PR could not be read afterwards: ${error}`);
  const undo = await setMark(commit, "failure", `PR ${number} was not merged`);
  stop(
    undo.ok
      ? `${result}. ${MARK} taken back from ${commit}: ${reason}`
      : `${result}: ${reason}\n` +
          `${commit} MAY STILL HAVE ${MARK}, so it could be merged without a new ` +
          `approval. Taking it back failed: ${undo.error}`,
  );
}

/**
 * pnpm 9 adds its arguments to the command in package.json as JSON strings, and
 * a shell would run a `$(…)` inside those. So package.json ends in a here
 * document, which makes them this script's input (as in dev-sql.sh).
 */
function pnpmArgs() {
  const input = readFileSync(0, "utf8");
  const string = /"(?:[^"\\]|\\.)*"/g;
  if (input.replace(string, "").trim()) stop("unreadable arguments from pnpm");
  return (input.match(string) ?? []).map((s) => JSON.parse(s));
}

async function main() {
  let args = process.argv.slice(2);
  const checkOnly = args[0] === "--check";
  if (checkOnly) args.shift();
  if (args[0] === "--pnpm-args") args = pnpmArgs();

  const [number = "", commit = "", title = ""] = args;
  const valid =
    /^[1-9]\d{0,8}$/.test(number) &&
    (checkOnly
      ? args.length === 1
      : args.length === 3 && /^[0-9a-f]{40}$/.test(commit) && title !== "");
  if (!valid) {
    console.error(
      checkOnly
        ? "usage: pnpm land:check <pr>"
        : "usage: pnpm land <pr> <full commit> '<PR title>'\n" +
            "'pnpm land:check <pr>' prints the exact command",
    );
    return 2;
  }
  await (checkOnly ? check(number) : land(number, commit, title));
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  // An unexpected error is a refusal too, never a pass.
  console.error(`✘ ${error instanceof Stop ? error.message : error.stack}`);
  process.exitCode = 1;
}
