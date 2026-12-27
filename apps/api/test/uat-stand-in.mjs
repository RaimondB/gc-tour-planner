// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// For uat-script.spec.ts: runs scripts/uat.mjs with stand-ins for docker, git,
// tar, flock, gh and scripts/land.mjs, which keep UAT and GitHub in one object
// and refuse calls they don't know. Hundreds of runs share this one process:
// every run loads the script anew, and real programs would slow down the tests
// next to it. uat-command.spec.ts uses the one for gh.

import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import {
  existsSync,
  readFileSync,
  readSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

// Every run loads the script again, which listens to these again. Node's warning
// about that would come in the error output of a test.
for (const emitter of [process, process.stdout, process.stderr]) {
  emitter.setMaxListeners(0);
}
process.env.UAT_RETRY_MS = "0";

const DUMP = "a complete dump";
let world; // what runs, set per run
let onCall; // what the test does to a call

class Refused extends Error {}
const refuse = (message) => {
  throw new Refused(message);
};

const after = (args, flag) => args[args.indexOf(flag) + 1];
const image = (ref) => {
  const found = Object.entries(world.images).find(
    ([id, { names }]) => id === ref || names.includes(ref),
  );
  return found ?? refuse(`No such image: ${ref}`);
};
const container = (id) => {
  for (const list of Object.values(world.containers)) {
    for (const one of list) if (one.id === id) return one;
  }
  return refuse(`No such container: ${id}`);
};
const name = (id, tag) => {
  for (const other of Object.values(world.images)) {
    other.names = other.names.filter((n) => n !== tag);
  }
  world.images[id].names.push(tag);
};

/** As git's id of a file: another one for another text. */
const textId = (text) =>
  Buffer.from(`text ${text}`).toString("hex").padEnd(40, "0").slice(0, 40);

function git(args) {
  const call = args.join(" ");
  const known = (text) => {
    const all = world.commits.filter((commit) => commit.startsWith(text));
    return all.length === 1 ? all[0] : refuse("unknown revision");
  };
  if (call.startsWith("rev-parse --path-format=absolute --git-dir")) {
    return `${world.gitDir}\n${world.commonDir}`;
  }
  if (call === "rev-parse --abbrev-ref HEAD") return world.branch;
  if (call === "rev-parse HEAD") return world.head;
  if (
    call ===
    "status --porcelain -- scripts/uat.mjs scripts/land.mjs package.json"
  ) {
    return world.changed;
  }
  if (args[0] === "ls-remote") {
    return args
      .slice(2)
      .filter((ref) => world.github[ref])
      .map((ref) => `${world.github[ref]}\t${ref}`)
      .join("\n");
  }
  if (args[0] === "cat-file")
    return known(args[2].replace("^{commit}", "")) && "";
  if (args[0] === "fetch") return world.commits.push(args.at(-1)) && "";
  if (call.startsWith("rev-parse --verify --quiet")) {
    return known(args[3].replace("^{commit}", ""));
  }
  if (args[0] === "archive") {
    const commit = args[4] === "HEAD" ? world.head : known(args[4]);
    writeFileSync(after(args, "-o"), commit);
    return "";
  }
  if (args[0] === "rev-list") return String(world.behind);
  if (args[0] === "diff") {
    return (world.diffs[`${args[2]}..${args[3]}`] ?? [])
      .filter((file) => args.slice(5).some((path) => file.startsWith(path)))
      .join("\n");
  }
  if (args[0] === "ls-tree") {
    const commit = args[1];
    const files = world.migrations[commit] ?? refuse("no such commit");
    // Any text will do as an id, as long as it's another one after an edit.
    return [".gitkeep", ...files.map((f) => (f.includes(".") ? f : `${f}.sql`))]
      .map((file) => {
        const edit = world.edits[commit]?.[file] ?? "";
        return `100644 blob ${textId(edit)}\tpackages/db/migrations/${file}`;
      })
      .join("\n");
  }
  if (args[0] === "log") {
    const file = args.at(-1);
    const history = world.history[file] ?? [[known(args.at(-3)), ""]];
    return history
      .map(([commit, text]) => {
        const ids = `${"0".repeat(40)} ${textId(text)}`;
        return `${commit}\n\n:100644 100644 ${ids} M\t${file}`;
      })
      .join("\n");
  }
  return refuse(`the stand-in for git doesn't know: ${call}`);
}

function compose(args) {
  const dir = after(args, "--project-directory");
  const commit = readFileSync(join(dir, "../COMMIT"), "utf8");
  const files = args.flatMap((arg, i) => (args[i - 1] === "-f" ? [arg] : []));
  const rest = args.slice(args.lastIndexOf("-f") + 2);
  if (args[2] !== "gctp") refuse("another project");
  if (rest[0] === "config") {
    if (after(args, "--env-file") !== "/dev/null")
      refuse("would show settings");
    return JSON.stringify(world.compose[commit] ?? world.compose.default);
  }
  if (after(args, "--env-file") !== world.envFile) refuse("wrong settings");
  const { services } = JSON.parse(readFileSync(files[1], "utf8"));
  if (rest[0] === "build") {
    for (const service of rest.slice(1)) {
      const id = world.nextImages[service];
      const [label] = Object.values(services[service].build.labels);
      world.images[id] = { names: [], label, commit, ...world.next[service] };
      name(id, services[service].image);
    }
    return "";
  }
  const service = rest.at(-1);
  const [id] = image(services[service].image);
  if (services[service].pull_policy !== "never") refuse("would pull");
  if (rest[0] === "up") {
    if (
      rest.join(" ") !==
      `up -d --no-deps --no-build --force-recreate ${service}`
    ) {
      refuse("would touch other services");
    }
    world.recreated.push(service);
    world.containers[service] = [
      {
        id: `${service}-${world.recreated.length}`,
        image: id,
        running: !world.images[id].broken,
        restarts: world.images[id].broken ? 5 : 0,
        started: String(world.recreated.length),
      },
    ];
    return "";
  }
  if (rest.join(" ") === "run --rm --no-deps -T migrate") {
    const todo = world.migrations[commit].filter(
      (m) => !world.applied.includes(m),
    );
    if (world.migrationError) {
      world.applied.push(...todo.slice(0, world.migrationsBeforeError));
      refuse(world.migrationError);
    }
    world.applied.push(...todo);
    return "";
  }
  return refuse(`the stand-in for compose doesn't know: ${rest.join(" ")}`);
}

function docker(args, stdio) {
  const call = args.join(" ");
  const format = after(args, "--format");
  if (args[0] === "compose") return compose(args);
  if (args[0] === "ps") {
    const [, service] = /compose\.service=(\w+)/.exec(call);
    if (service === "migrate") return world.migrating;
    return (world.containers[service] ?? []).map(({ id }) => id).join("\n");
  }
  if (call.startsWith("container inspect")) {
    if (/Env|json \.(Config )?}}/.test(format)) refuse("would show settings");
    return args
      .slice(4)
      .map((id) => JSON.stringify(container(id)))
      .join("\n");
  }
  if (call.startsWith("image inspect --format {{.Size}}")) {
    return args
      .slice(4)
      .map((id) => image(id) && 2 ** 30)
      .join("\n");
  }
  if (call.startsWith("image ls --no-trunc --format {{.ID}} ")) {
    return Object.entries(world.images)
      .flatMap(([id, { names }]) =>
        names.filter((n) => n.startsWith(`${args.at(-1)}:`)).map(() => id),
      )
      .join("\n");
  }
  if (call.startsWith("image inspect")) {
    const [id, { label = "" }] = image(args.at(-1));
    return format === "{{.Id}}" ? id : label;
  }
  if (call.startsWith("image ls")) {
    return Object.entries(world.images)
      .flatMap(([id, { names, label }]) =>
        label
          ? names
              .filter((n) => n.startsWith(`${args.at(-1)}:`))
              .map((n) => `${n.split(":")[1]} ${id}`)
          : [],
      )
      .join("\n");
  }
  if (args[0] === "tag") return name(image(args[1])[0], args[2]) ?? "";
  if (args[0] === "run") return page(image(args[8])[1]);
  if (args[0] === "exec") return exec(args, call, stdio);
  return refuse(`the stand-in for docker doesn't know: ${call}`);
}

const page = ({ commit, label, noScript }) =>
  `<!doctype html>${commit ?? label}` +
  (noScript ? "" : '<script src="/assets/app.js"></script>');

function exec(args, call, stdio) {
  if (call.includes(" wget ")) {
    const api = world.containers.api[0];
    const [, web] = image(container(args[1]).image);
    const [, path] = /127\.0\.0\.1(.*)$/.exec(call);
    const apiImage = world.images[api?.image];
    if (path === "/api/health") {
      if (!api?.running || apiImage.sick) refuse("502 Bad Gateway");
      return '{"status":"ok","uptime":1}';
    }
    if (path === "/") return page(web.stale ? { commit: "stale" } : web);
    return web.lostScript ? page(web) : "console.log(1)";
  }
  if (call.includes("psql")) {
    if (!call.includes("default_transaction_read_only=on")) refuse("can write");
    const sql = args.at(-1);
    if (sql.includes("pg_terminate_backend")) {
      for (const part of [
        "application_name = 'gctp-uat-backup'",
        "usename = current_user",
        "datname = current_database()",
      ]) {
        if (!sql.includes(part)) refuse("would end the work of others");
      }
      return world.dumpStays ? refuse("connection lost") : "1";
    }
    if (sql.includes("pg_database_size")) return String(world.databaseSize);
    return world.applied.join("\n");
  }
  if (call.includes("pg_dump")) {
    if (!call.includes("PGAPPNAME=gctp-uat-backup ")) refuse("no name");
    writeSync(stdio[1], world.dump ?? DUMP);
    return "";
  }
  if (call.includes("pg_restore -f /dev/null")) {
    const buffer = Buffer.alloc(100);
    const text = buffer.toString("utf8", 0, readSync(stdio[0], buffer));
    return text === DUMP ? "" : refuse("unexpected end of file");
  }
  return refuse(`the stand-in for docker exec doesn't know: ${call}`);
}

function flock(args) {
  const file = args.length > 2 ? args.at(-2) : "ours";
  const held = world.locked.some((part) => file.includes(part));
  return held ? { code: args.length > 2 ? 9 : 1, error: "" } : { code: 0 };
}

function tar(args) {
  writeFileSync(join(args[3], "COMMIT"), readFileSync(args[1]));
  return "";
}

const REPO = "RaimondB/gc-tour-planner";
const prHead = ({ branch, head }) =>
  head ?? world.github[`refs/heads/${branch}`];

/** What GitHub answers to uat.mjs and to the real land.mjs. */
function gh(args) {
  const call = args.join(" ");
  const [, branch] =
    /^api --method GET repos\/RaimondB\/gc-tour-planner\/pulls -f state=open -f base=main -f head=RaimondB:(\S+)$/.exec(
      call,
    ) ?? [];
  if (branch) {
    if (world.prAnswer) return world.prAnswer;
    return JSON.stringify(
      world.prs
        .filter((pr) => pr.branch === branch)
        .map((pr) => ({
          number: pr.number,
          base: { ref: "main" },
          // null: a fork that was deleted
          head: {
            ref: branch,
            repo: pr.repo === null ? null : { full_name: pr.repo ?? REPO },
          },
        })),
    );
  }
  const list = (key, items) =>
    JSON.stringify({ total_count: items.length, [key]: items });
  for (const pr of world.prs) {
    const commit = `api repos/${REPO}/commits/${prHead(pr)}`;
    const app = { id: 15368 };
    const passed = { status: "completed", conclusion: "success", app };
    if (call === `api repos/${REPO}/pulls/${pr.number}`) {
      return JSON.stringify({
        ...{ number: pr.number, title: "a title", state: "open" },
        ...{ draft: false, merged: false, base: { ref: "main" } },
        head: { sha: prHead(pr) },
      });
    }
    if (call === `api repos/${REPO}/compare/main...${prHead(pr)}`) {
      return JSON.stringify({ behind_by: 0, files: [{ filename: "a.sql" }] });
    }
    if (call === `${commit}/check-runs?per_page=100`) {
      const runs = ["build", "licenses", "e2e"].map((run) =>
        pr.unfinished?.includes(run)
          ? { name: run, status: "in_progress", conclusion: null, app }
          : { name: run, ...passed },
      );
      return list("check_runs", runs);
    }
    if (call === `${commit}/check-suites?per_page=100`) {
      return list("check_suites", [passed]);
    }
    if (call === `${commit}/status?per_page=100`) return list("statuses", []);
    if (
      call.startsWith("api graphql -f query=query{") &&
      call.includes(`pullRequest(number:${pr.number})`)
    ) {
      const reviewThreads = { totalCount: 0, nodes: [] };
      return JSON.stringify({
        data: { repository: { pullRequest: { reviewThreads } } },
      });
    }
  }
  return refuse(`the stand-in for gh doesn't know: ${call}`);
}

/** `land.mjs --check`, in the words of the real one: see "the real land:check". */
function land(args) {
  const [script, flag, number] = args;
  const pr = world.prs.find((one) => String(one.number) === number);
  if (!script.endsWith("/scripts/land.mjs") || flag !== "--check" || !pr) {
    refuse(`unexpected program ${args.join(" ")}`);
  }
  if (pr.landError) refuse(pr.landError);
  if (pr.unfinished?.length > 0) {
    const reasons = pr.unfinished.map(
      (name) => `\n  - the check '${name}' has not finished`,
    );
    refuse(`✘ PR ${number} can't land yet:${reasons.join("")}`);
  }
  return (
    `✔ PR ${number} can land. The command, for the owner to approve:\n\n` +
    `pnpm land ${number} ${prHead(pr)} 'a title'\n`
  );
}

function answer(command, args, stdio) {
  try {
    if (command === "flock") return flock(args);
    const programs = { git, docker, tar, gh, [process.execPath]: land };
    if (!programs[command]) refuse(`unexpected program ${command}`);
    const output = programs[command](args, stdio);
    return { code: 0, output };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { code: 1, error: error.message };
  }
}

/**
 * `--as docker …`: one call as a real program, for the test with real signals.
 * The script passes only a few variables on, so everything is found from HOME.
 */
if (process.argv[2] === "--as") {
  const file = (name) => join(process.env.HOME, name);
  world = JSON.parse(readFileSync(file("state.json"), "utf8"));
  const [command, ...args] = process.argv.slice(3);
  if (world.holdAt && args.join(" ").includes(world.holdAt)) {
    writeFileSync(file("held"), "");
    const shared = new Int32Array(new SharedArrayBuffer(4));
    // Longer than the test itself waits. Without an end it would outlive a test
    // run that was killed.
    const end = Date.now() + 4 * 60_000;
    while (!existsSync(file("go"))) {
      if (Date.now() > end) process.exit(97);
      Atomics.wait(shared, 0, 0, 20);
    }
  }
  const { code, output, error } = answer(command, args, [0, 1]);
  writeFileSync(file("state.json"), JSON.stringify(world));
  writeSync(1, output ?? "");
  writeSync(2, error ?? "");
  process.exit(code);
}

childProcess.spawn = (command, args, { stdio, env }) => {
  if (command === "gh" || command === process.execPath) {
    if (env.GH_TOKEN !== "a-token") throw new Error("gh is not signed in");
  } else {
    const leaked = Object.keys(env).filter((n) =>
      /POSTGRES|COMPOSE|GIT|GH_/.test(n),
    );
    if (leaked.length > 0) throw new Error(`leaked ${leaked}`);
  }
  const child = new EventEmitter();
  child.stderr = new PassThrough();
  child.stdout = stdio[1] === "pipe" ? new PassThrough() : null;
  const result = onCall(`${command} ${args.join(" ")}`, () =>
    answer(command, args, stdio),
  );
  if (!result) return child; // killed: the script never hears of it again
  child.stdout?.end(result.output ?? "");
  child.stderr.end(result.error ?? "");
  const streams = [child.stdout, child.stderr].filter(Boolean);
  const ends = streams.map((s) => new Promise((done) => s.on("end", done)));
  Promise.all(ends).then(() => child.emit("close", result.code, null));
  return child;
};
syncBuiltinESMExports();

let loads = 0;

/**
 * One run. `at` names a call by its number, and `event` what happens there:
 * - "fail": it does nothing and fails, "fail-after": it works but fails;
 * - "interrupt": Ctrl-C while it runs;
 * - "kill-before", "kill-after": the script is killed; "kill-during": the same,
 *   and a container that was being replaced is gone.
 * `changes` happen to UAT after the first call that contains their text.
 */
async function run({ root, state, args, at, event, changes = [] }) {
  world = state;
  const calls = [];
  const waiting = [...changes];
  let killed;
  const kill = new Promise((resolve) => (killed = resolve));
  onCall = (call, work) => {
    calls.push(call);
    let result;
    if (calls.length === at) {
      if (event === "fail") return { code: 1, error: "it failed" };
      if (event === "interrupt") process.emit("SIGINT");
      if (event === "kill-before") return void killed(true);
      if (event === "kill-during") {
        const service = / up .* (\w+)$/.exec(call)?.[1];
        if (service) world.containers[service] = [];
        return void killed(true);
      }
      result = work();
      if (event === "kill-after") return void killed(true);
      if (event === "fail-after") return { code: 1, error: "it failed" };
    }
    result ??= work();
    const i = waiting.findIndex(({ after: text }) => call.includes(text));
    if (i >= 0) {
      const [{ merge }] = waiting.splice(i, 1);
      Object.assign(world, merge);
    }
    return result;
  };

  let stdout = "";
  let stderr = "";
  console.log = (text) => (stdout += `${text}\n`);
  console.error = (text) => (stderr += `${text}\n`);
  process.exitCode = undefined;
  process.argv = [process.argv[0], "uat.mjs", ...args];
  const url = pathToFileURL(join(root, "scripts/uat.mjs"));
  const ended = await Promise.race([
    import(`${url.href}?${++loads}`).then(() => false),
    kill,
  ]);
  const status = ended ? "killed" : process.exitCode;
  process.exitCode = undefined;
  process.removeAllListeners("SIGINT");
  const journal = existsSync(join(state.commonDir, "gctp-uat/change.json"));
  return { status, stdout, stderr, calls, state: world, journal };
}

let queue = Promise.resolve();
process.on("message", ({ id, ...job }) => {
  queue = queue.then(async () => {
    try {
      process.send({ id, result: await run(job) });
    } catch (error) {
      process.send({ id, error: error.stack });
    }
  });
});
