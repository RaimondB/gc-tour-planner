// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The only way a PR lands on main (docs/sdlc/branching-and-prs.md, Merge policy):
//
//   pnpm land:check <pr>                         read-only: may it land, and with which command
//   pnpm land <pr> <full commit> '<PR title>'    marks that commit owner-approved and merges it
//
// The owner approves the `pnpm land` command by its arguments, so it does
// nothing unless they are exactly what GitHub has.
// Exit codes: 0 done (or, for the check, ready), 1 refused or failed, 2 usage.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const REPO = "RaimondB/gc-tour-planner";
const MARK = "owner-approval";
const REQUIRED = ["build", "licenses"];
const ACTIONS_APP = 15368; // GitHub Actions; another app can't stand in for our CI
const GREEN = ["success", "neutral", "skipped"]; // what GitHub counts as passed

class Stop extends Error {}
const stop = (message) => {
  throw new Stop(message);
};

function gh(...args) {
  const run = spawnSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_HOST: "github.com" },
  });
  const error =
    run.error?.message ?? (run.stderr.trim() || `exit ${run.status}`);
  return { ok: !run.error && run.status === 0, out: run.stdout, error };
}

/** One GitHub API answer. Anything but valid JSON with a zero exit stops the run. */
function api(path, ...options) {
  const { ok, out, error } = gh("api", `repos/${REPO}/${path}`, ...options);
  if (!ok) stop(`GitHub could not be asked for ${path}: ${error}`);
  try {
    return JSON.parse(out);
  } catch {
    return stop(`unexpected answer from GitHub for ${path}`);
  }
}

/** A complete list. A second page would hide checks, so it is refused. */
function list(path, key) {
  const answer = api(`${path}?per_page=100`);
  const items = answer?.[key];
  if (!Array.isArray(items) || answer.total_count !== items.length) {
    stop(`incomplete answer from GitHub for ${path}`);
  }
  return items;
}

function readPr(number) {
  const pr = api(`pulls/${number}`);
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
    [found.title, found.state, found.base].every(
      (v) => typeof v === "string",
    ) &&
    [found.draft, found.merged].every((v) => typeof v === "boolean") &&
    /^[0-9a-f]{40}$/.test(found.head);
  if (!valid) stop(`unexpected answer from GitHub for PR ${number}`);
  return found;
}

/** Why this PR can't land, whatever its checks say. */
function prProblems(pr) {
  const problems = [];
  if (pr.state !== "open") problems.push("the PR is closed");
  if (pr.draft) problems.push("the PR is a draft");
  if (pr.base !== "main")
    problems.push(`the PR goes to '${pr.base}', not main`);
  // Invisible or reordering characters would make the approved line misleading.
  if (/\p{C}/u.test(pr.title)) {
    problems.push("the title has invisible or control characters");
  }
  return problems;
}

/** Why this commit can't land: behind main, or a check that isn't green. */
function commitProblems(commit) {
  const problems = [];
  const { behind_by: behind } = api(`compare/main...${commit}`) ?? {};
  if (!Number.isInteger(behind)) stop("unexpected answer from GitHub for main");
  if (behind > 0)
    problems.push(`the branch is ${behind} commit(s) behind main`);

  const runs = list(`commits/${commit}/check-runs`, "check_runs");
  for (const name of REQUIRED) {
    const own = runs.filter(
      (run) => run.name === name && run.app?.id === ACTIONS_APP,
    );
    if (own.length === 0) problems.push(`the check '${name}' did not run`);
    // Skipped counts as passed on GitHub, but then nothing was built.
    else if (
      own.some((r) => r.status === "completed" && r.conclusion === "skipped")
    ) {
      problems.push(`the check '${name}' was skipped`);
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
  const suites = list(`commits/${commit}/check-suites`, "check_suites");
  for (const suite of suites.filter((s) => s.app?.id === ACTIONS_APP)) {
    if (suite.status !== "completed") {
      problems.push("a CI workflow has not finished");
    } else if (!GREEN.includes(suite.conclusion)) {
      problems.push(`a CI workflow is not green: ${suite.conclusion}`);
    }
  }

  for (const status of list(`commits/${commit}/status`, "statuses")) {
    if (status.context !== MARK && status.state !== "success") {
      problems.push(`the status '${status.context}' is ${status.state}`);
    }
  }
  return [...new Set(problems)];
}

const lines = (problems) => problems.map((p) => `\n  - ${p}`).join("");
const shellQuote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

function check(number) {
  const pr = readPr(number);
  if (pr.merged) stop(`PR ${number} is already merged`);
  const problems = [...prProblems(pr), ...commitProblems(pr.head)];
  if (problems.length > 0) {
    stop(`PR ${number} can't land yet:${lines(problems)}`);
  }
  console.log(
    `✔ PR ${number} can land. The command, for the owner to approve:\n`,
  );
  console.log(`pnpm land ${number} ${pr.head} ${shellQuote(pr.title)}`);
}

function land(number, commit, title) {
  const pr = readPr(number);
  if (pr.merged) {
    if (pr.head !== commit) {
      stop(`PR ${number} is already merged, but with commit ${pr.head}`);
    }
    console.log(`✔ PR ${number} is already merged. Nothing changed.`);
    return;
  }
  const problems = prProblems(pr);
  if (pr.head !== commit) problems.push(`the PR's last commit is ${pr.head}`);
  if (pr.title !== title) {
    problems.push(`the PR's title is ${JSON.stringify(pr.title)}`);
  }
  if (problems.length === 0) problems.push(...commitProblems(commit));
  if (problems.length > 0) {
    stop(`PR ${number} not merged, nothing changed:${lines(problems)}`);
  }

  const mark = gh(
    ...["api", "--method", "POST", `repos/${REPO}/statuses/${commit}`],
    ...["-f", "state=success", "-f", `context=${MARK}`],
    ...["-f", `description=The owner approved merging PR ${number}`],
  );
  if (!mark.ok) {
    stop(
      `PR ${number} not merged: setting ${MARK} on ${commit} failed ` +
        `(it may be set all the same): ${mark.error}`,
    );
  }
  console.log(`✔ ${MARK} set on ${commit}`);

  const merge = gh(
    ...["pr", "merge", number, "--repo", REPO],
    ...["--merge", "--match-head-commit", commit],
  );
  // Ask GitHub instead of trusting the exit code: a lost connection can hide a
  // merge that did happen.
  let after;
  try {
    after = readPr(number);
  } catch (error) {
    stop(
      `the commit is marked, but whether PR ${number} was merged is unknown. ` +
        `Run 'pnpm land:check ${number}'. ${merge.ok ? "" : `${merge.error}\n`}${error.message}`,
    );
  }
  if (!after.merged) {
    stop(
      `MARKED BUT NOT MERGED: ${commit} has ${MARK}, PR ${number} is still open. ` +
        `${merge.ok ? "GitHub gave no reason" : merge.error}`,
    );
  }
  console.log(`✔ PR ${number} merged into main with a merge commit`);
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

function main() {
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
  if (checkOnly) check(number);
  else land(number, commit, title);
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  // An unexpected error is a refusal too, never a pass.
  console.error(`✘ ${error instanceof Stop ? error.message : error.stack}`);
  process.exitCode = 1;
}
