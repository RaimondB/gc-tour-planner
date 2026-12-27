// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The only way to change which version UAT runs (docs/sdlc/release-and-deploy.md):
//
//   pnpm uat check <branch>      read-only: may it go to UAT, and with which command
//   pnpm uat deploy <branch> <full commit> --replaces <version> [--migration <name>]...
//   pnpm uat back <full commit> --replaces <version>
//
// The owner approves the command by its arguments, so it does nothing unless
// they are exactly what GitHub, UAT's containers and UAT's database have. It
// touches only migrate, api, jobs and web. Everything that can fail early is
// done before the first change; after that it finishes or puts the old version
// back, also when it is interrupted or run again after a kill.
// Exit codes: 0 done (or, for the check, ready), 1 refused or failed, 2 usage.

import { spawn } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

// No option changes this: the tests use a copy of the script with another name.
const PROJECT = "gctp";

const OWNER = "RaimondB"; // as in land.mjs
const REPO = `${OWNER}/gc-tour-planner`;

const ROOT = realpathSync(join(dirname(fileURLToPath(import.meta.url)), ".."));
const ENV_FILE = join(ROOT, "infra/.env");
const MIGRATIONS = "packages/db/migrations";
const LABEL = "org.opencontainers.image.revision";

// In the order of the switch: web resolves the api's address when it starts,
// and nobody waits for jobs.
const RUNNING = ["api", "web", "jobs"];
const OURS = ["migrate", ...RUNNING];

const RETRY_MS = Number(process.env.UAT_RETRY_MS ?? 2000); // the tests set 0
const HEALTH_ATTEMPTS = 60;
const MINUTE = 60_000;
const GIB = 1024 ** 3;

class Stop extends Error {}
const stop = (message) => {
  throw new Stop(message);
};
const lines = (items) =>
  [...new Set(items)].map((item) => `\n  - ${item}`).join("");
const say = (message) => console.log(message);

// ─── Running programs ───────────────────────────────────────────────────────

let lockFd; // set while this run changes UAT
let interrupted = false;
let stoppable; // the program that an interrupt may end
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (!interrupted) {
      say("! interrupt received: this stops before UAT changes, or finishes");
    }
    interrupted = true;
    stoppable?.();
  });
}
// A closed terminal or pipe must not end the run halfway.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", () => {});
}

// Only what docker and git need: an exported POSTGRES_USER or COMPOSE_FILE
// would win over infra/.env and the arguments.
const childEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    /^(PATH|HOME|USER|LANG|TMPDIR|XDG_\w+|DOCKER_CONFIG|SSH_AUTH_SOCK)$/.test(
      name,
    ),
  ),
);
// gh can be signed in through its own variables or the desktop's key store, so
// what only asks GitHub gets everything, as when somebody starts it by hand.
const githubEnv = {
  ...process.env,
  GH_PROMPT_DISABLED: "1",
  GH_HOST: "github.com",
};

/**
 * Runs a program in its own process group, where an interrupt of ours doesn't
 * reach it. It also holds our lock, so after a hard kill of this script nobody
 * can start another UAT change while the program still runs.
 */
function run(
  command,
  args,
  {
    stdin = "ignore",
    stdout = "pipe",
    timeout = MINUTE,
    canStop = false,
    env = childEnv,
  } = {},
) {
  return new Promise((done) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      detached: true,
      stdio: [stdin, stdout, "pipe", lockFd ?? "ignore"],
      env,
    });
    let out = "";
    let err = "";
    let ended;
    const end = (reason) => {
      ended ??= reason;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // It just ended by itself.
      }
    };
    const timer = timeout && setTimeout(() => end("took too long"), timeout);
    if (canStop) stoppable = () => end("interrupted");
    child.stdout?.setEncoding("utf8").on("data", (data) => (out += data));
    child.stderr.setEncoding("utf8").on("data", (data) => (err += data));
    const finish = (result) => {
      clearTimeout(timer);
      if (canStop) stoppable = undefined;
      done(result);
    };
    child.on("error", (e) =>
      finish({ ok: false, out, error: hideSettings(e.message) }),
    );
    child.on("close", (code, signal) =>
      finish({
        ok: code === 0 && !ended,
        code,
        out,
        error: hideSettings(
          ended ?? (tail(err) || `ended with ${signal ?? `exit code ${code}`}`),
        ),
      }),
    );
    if (canStop && interrupted) stoppable();
  });
}
const tail = (text) => text.trim().split("\n").slice(-30).join("\n");

/** The output of a program that has to work. */
async function read(what, command, args, options) {
  const { ok, out, error } = await run(command, args, options);
  if (!ok) stop(`${what}: ${error}`);
  return out.trim();
}
const git = (what, ...args) => read(what, "git", args);
const docker = (what, ...args) => read(what, "docker", args);
const words = (text) => text.split(/\s+/).filter(Boolean);

function parse(what, text) {
  try {
    return JSON.parse(text);
  } catch {
    return stop(`unexpected answer for ${what}`);
  }
}

// ─── Settings: names may be shown, values never ─────────────────────────────

function readSettings(file) {
  const settings = new Map();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const [, name, raw] =
      /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=(.*)$/.exec(line) ?? [];
    if (!name) continue;
    const quoted = /^\s*(["'])(.*?)\1/.exec(raw);
    settings.set(name, quoted ? quoted[2] : raw.replace(/\s#.*$/, "").trim());
  }
  return settings;
}

let settings = new Map();
let secrets = [];

function loadSettings() {
  if (!existsSync(ENV_FILE)) stop("infra/.env doesn't exist");
  settings = readSettings(ENV_FILE);
  const example = join(ROOT, "infra/.env.example");
  // A value that is in the public example is no secret, and hiding "gctp"
  // everywhere would make errors unreadable.
  const known = new Set(
    existsSync(example)
      ? [...readSettings(example).values()].flatMap(withParts)
      : [],
  );
  secrets = [...settings.values()]
    .flatMap(withParts)
    .filter((value) => value.length > 3 && !known.has(value))
    .sort((a, b) => b.length - a.length);
}

/** A value and, when it is an address, everything in it that says something. */
function withParts(value) {
  if (!URL.canParse(value)) return [value];
  const url = new URL(value);
  const parts = [
    ...[url.username, url.password, url.hostname, url.pathname.slice(1)],
    ...url.searchParams.values(),
  ];
  return [value, ...parts, ...parts.map(decode)];
}
function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * For what other programs say. Our own text holds only names, commits and
 * errors that went through here, and must stay whole: people copy it.
 */
const hideSettings = (text) =>
  secrets.reduce((t, secret) => t.replaceAll(secret, "<setting>"), text);

// ─── This checkout and GitHub ───────────────────────────────────────────────

let stateDir; // in the git directory that all worktrees share

/** A branch's own copy of this script would deploy it by its own rules. */
async function requireMainFolder() {
  const [gitDir, common] = (
    await git(
      "this isn't a git checkout",
      ...["rev-parse", "--path-format=absolute", "--git-dir"],
      "--git-common-dir",
    )
  ).split("\n");
  if (gitDir !== common) {
    stop("run this from the main folder, not from a worktree");
  }
  stateDir = join(common, "gctp-uat");
  const branch = await git(
    "the current branch can't be read",
    ...["rev-parse", "--abbrev-ref", "HEAD"],
  );
  if (branch !== "main") stop(`the main folder is on '${branch}', not on main`);
  const changed = await git(
    "the main folder can't be read",
    ...["status", "--porcelain", "--"],
    ...["scripts/uat.mjs", "scripts/land.mjs", "package.json"],
  );
  if (changed) stop("the main folder has another version of this command");
}

/** The last commit of the branch and of main on GitHub, both available here. */
async function readGitHub(branch) {
  const names = ["refs/heads/main", `refs/heads/${branch}`];
  const answer = await git(
    "GitHub could not be asked for the branch",
    ...["ls-remote", "origin", ...names],
  );
  const heads = Object.fromEntries(
    answer.split("\n").map((line) => line.split("\t").reverse()),
  );
  const [main, commit] = names.map((name) => heads[name]);
  if (!/^[0-9a-f]{40}$/.test(main)) stop("unexpected answer from GitHub");
  if (!commit) stop(`GitHub has no branch '${branch}'`);
  if ((await git("main can't be read", "rev-parse", "HEAD")) !== main) {
    stop("the main folder is not on the latest main: run 'git pull' there");
  }
  if (!(await isCommit(commit))) {
    await git(
      "the branch could not be fetched",
      ...["fetch", "--quiet", "--no-tags", "--no-write-fetch-head"],
      ...["origin", commit],
    );
  }
  return { main, commit };
}
const isCommit = async (commit) =>
  (await run("git", ["cat-file", "-e", `${commit}^{commit}`])).ok;

/** The number of the branch's open PR to main, or nothing. */
async function findPr(branch) {
  const what = "the branch's PR";
  const answer = parse(
    what,
    await read(
      `GitHub could not be asked for ${what}`,
      "gh",
      [
        ...["api", "--method", "GET", `repos/${REPO}/pulls`],
        ...["-f", "state=open", "-f", "base=main"],
        ...["-f", `head=${OWNER}:${branch}`],
      ],
      { env: githubEnv },
    ),
  );
  if (!Array.isArray(answer)) stop(`unexpected answer for ${what}`);
  // Looked at again here: a fork can have a branch with the same name.
  const pr = answer.find(
    ({ head, base }) =>
      head?.repo?.full_name === REPO &&
      head.ref === branch &&
      base?.ref === "main",
  );
  if (pr && !Number.isInteger(pr.number)) stop(`unexpected answer for ${what}`);
  return pr?.number;
}

/**
 * Why migrations that main lacks can't become final yet. When the PR is ready to
 * merge is for land.mjs to say, about exactly the commit that goes to UAT.
 */
async function notReadyToMerge(branch, commit, names) {
  const final =
    names.length === 1
      ? `the new migration ${names[0]} becomes final on UAT`
      : `the new migrations ${names.join(", ")} become final on UAT`;
  const number = await findPr(branch);
  if (!number) {
    return [
      `${final}, so the branch first needs an open PR that is ready to merge`,
    ];
  }
  const { ok, out, error } = await run(
    process.execPath,
    [join(ROOT, "scripts/land.mjs"), "--check", String(number)],
    { env: githubEnv, timeout: 5 * MINUTE },
  );
  if (ok && out.includes(`\npnpm land ${number} ${commit} `)) return [];
  const listed = error.split("\n").filter((line) => line.startsWith("  - "));
  const reasons = ok
    ? [
        "  - its last commit is no longer the one looked at here: run this again",
      ]
    : listed.length > 0
      ? listed
      : [`  - 'pnpm land:check ${number}' failed: ${error.replace(/^✘ /, "")}`];
  return [
    `${final}, so PR ${number} must be ready to merge first:` +
      reasons.map((reason) => `\n    ${reason}`).join(""),
  ];
}

// ─── What UAT runs ──────────────────────────────────────────────────────────

const inProject = (service) => [
  ...["--filter", `label=com.docker.compose.project=${PROJECT}`],
  ...["--filter", `label=com.docker.compose.service=${service}`],
];

/** The containers of a service. Halfway a switch there can be none, or two. */
async function containers(service) {
  const ids = words(
    await docker(
      `UAT's ${service} can't be read`,
      ...["ps", "-aq", "--no-trunc", ...inProject(service)],
      ...["--filter", "label=com.docker.compose.oneoff=False"],
    ),
  );
  if (ids.length === 0) return [];
  // Only these fields: the full answer has every setting of the container.
  const fields =
    '{"id":{{json .Id}},"image":{{json .Image}},"running":{{json .State.Running}},' +
    '"restarts":{{json .RestartCount}},"started":{{json .State.StartedAt}}}';
  const answer = await docker(
    `UAT's ${service} can't be read`,
    ...["container", "inspect", "--format", fields, ...ids],
  );
  return answer.split("\n").map((line) => parse(`UAT's ${service}`, line));
}

const imageName = (service, tag) => `${PROJECT}-${service}:${tag}`;
const shortImage = (image) => image.replace("sha256:", "").slice(0, 12);

/** The commit in an image's label, or null: a version is never guessed. */
async function commitOf(image) {
  const { ok, out } = await run("docker", [
    ...["image", "inspect", "--format", `{{index .Config.Labels "${LABEL}"}}`],
    image,
  ]);
  const label = out.trim();
  if (!ok || !/^[0-9a-f]{7,40}$/.test(label)) return null;
  const found = await run("git", [
    ...["rev-parse", "--verify", "--quiet", `${label}^{commit}`],
  ]);
  const commit = found.out.trim();
  return found.ok && commit.startsWith(label) ? commit : null;
}

/** Per service its containers, and its image and commit when there is just one. */
async function readUat() {
  const uat = {};
  for (const service of RUNNING) {
    const found = await containers(service);
    const image = found.length === 1 ? found[0].image : null;
    uat[service] = {
      containers: found,
      image,
      commit: image && (await commitOf(image)),
      ok: found.length === 1 && found[0].running,
    };
  }
  return uat;
}

/**
 * The version as it stands after --replaces: one commit, or one version per
 * service when they differ or an image doesn't say its commit.
 */
function versionText(version) {
  const commits = new Set(RUNNING.map((service) => version[service].commit));
  const [first] = commits;
  if (commits.size === 1 && first) return first;
  return [...RUNNING]
    .sort()
    .map((service) => {
      const { commit, image } = version[service];
      return `${service}=${commit ?? `image:${shortImage(image)}`}`;
    })
    .join(",");
}
const oneCommit = (text) => /^[0-9a-f]{40}$/.test(text);

/** What really runs now, for a message about a failure. */
async function describeUat() {
  try {
    const uat = await readUat();
    return RUNNING.map((service) => {
      const { containers: found, commit, image, ok } = uat[service];
      if (found.length !== 1) return `${service}: ${found.length} containers`;
      const version = commit ?? `image ${shortImage(image)}`;
      return `${service}: ${version}, ${ok ? "running" : "NOT running"}`;
    });
  } catch (error) {
    return [`UAT can't be read: ${error.message}`];
  }
}

// ─── The compose file of a commit ───────────────────────────────────────────

const temporary = [];

/** A clean copy of exactly that commit, without the main folder's own files. */
async function exportCommit(commit, ...paths) {
  // With the lock it goes where only a run with the lock comes, so that the next
  // one knows what a kill left: see removeLeftovers.
  const parent = lockFd
    ? join(stateDir, "source-")
    : join(tmpdir(), "gctp-uat-");
  const dir = realpathSync(mkdtempSync(parent));
  temporary.push(dir);
  const archive = join(dir, "export.tar");
  await git(
    `${commit} can't be exported`,
    ...["archive", "--format=tar", "-o", archive, commit, "--", ...paths],
  );
  const target = join(dir, "source");
  mkdirSync(target);
  await read(`${commit} can't be exported`, "tar", [
    ...["-xf", archive, "-C", target],
  ]);
  rmSync(archive);
  return target;
}

const composeArgs = (dir, envFile, ...files) => [
  ...["compose", "-p", PROJECT, "--project-directory", join(dir, "infra")],
  ...["--env-file", envFile, "-f", join(dir, "infra/docker-compose.yml")],
  ...files.flatMap((file) => ["-f", file]),
];

/** The services of a commit, with the names of the settings, not their values. */
async function readCompose(commit) {
  const dir = await exportCommit(commit, "infra");
  const what = `the compose file of ${commit}`;
  const answer = await docker(
    `${what} can't be read`,
    ...composeArgs(dir, "/dev/null"),
    ...["config", "--no-interpolate", "--format", "json"],
  );
  const { services, ...rest } = parse(what, answer.replaceAll(dir, "/repo"));
  if (!services || !OURS.every((service) => services[service])) {
    stop(`${what} doesn't have ${OURS.join(", ")}`);
  }
  const others = Object.fromEntries(
    Object.entries(services).filter(([service]) => !OURS.includes(service)),
  );
  return { ours: OURS.map((service) => services[service]), others, rest };
}

/** The folders and files of this repo that a service mounts. */
const bindMounts = (service) =>
  (service.volumes ?? [])
    .map((volume) =>
      typeof volume === "string"
        ? volume.split(":")[0]
        : volume.type === "bind" && volume.source,
    )
    .filter((source) => source && /^[./~]/.test(source));

/** The files in this repo that the services we never touch are made of. */
function filesOfOthers({ others }) {
  return Object.values(others)
    .flatMap((service) => [
      ...(service.build ? [service.build.context ?? service.build] : []),
      ...bindMounts(service),
    ])
    .map((path) => relative("/repo", resolve("/repo/infra", path)))
    .filter((path) => path && !path.startsWith(".."));
}

/** The settings that our services use: name → whether it has no default. */
function settingsIn(compose) {
  const found = new Map();
  if (!compose) return found;
  const text = JSON.stringify(compose.ours).replaceAll("$$", "");
  for (const [, name, operator] of text.matchAll(
    /\$\{?([A-Za-z_]\w*)(:?[-+?])?/g,
  )) {
    const required = !operator || operator.endsWith("?");
    found.set(name, found.get(name) || required);
  }
  return found;
}

/** The other services that differ: changed, new or gone. */
const changedServices = ({ others: from }, { others: to }) =>
  [...new Set([from, to].flatMap(Object.keys))].filter(
    (name) => !isDeepStrictEqual(from[name], to[name]),
  );

/** Why the switch would need more than our four services, and what to know. */
async function composeProblems({ main, commit }, uat) {
  const problems = [];
  const notes = [];
  const branch = await readCompose(commit);
  const base = commit === main ? branch : await readCompose(main);
  const byHand = "do that by hand first (docs/sdlc/release-and-deploy.md)";

  for (const name of changedServices(base, branch)) {
    problems.push(`the branch changes the service '${name}': ${byHand}`);
  }
  if (!isDeepStrictEqual(branch.rest, base.rest)) {
    problems.push(`the branch changes networks or volumes: ${byHand}`);
  }
  const files = [
    ...new Set([branch, base].flatMap((compose) => filesOfOthers(compose))),
  ];
  const changedFiles = async (from, to) =>
    files.length === 0
      ? []
      : (
          await git(
            "the changed files can't be read",
            ...["diff", "--name-only", from, to, "--", ...files],
          )
        )
          .split("\n")
          .filter(Boolean);
  for (const file of await changedFiles(main, commit)) {
    problems.push(`the branch changes ${file}, of another service: ${byHand}`);
  }
  OURS.forEach((service, i) => {
    if (service !== "migrate" && bindMounts(branch.ours[i]).length > 0) {
      problems.push(`'${service}' mounts a folder of the repo: ${byHand}`);
    }
  });

  // UAT runs without the settings its current version lacks, so only a setting
  // that is new since then stops the deploy.
  const running = [...new Set(RUNNING.map((service) => uat[service].commit))];
  const known = running.every(Boolean);
  const before = new Map();
  const composes = new Map();
  for (const version of known ? running : []) {
    const compose = await readCompose(version);
    composes.set(version, compose);
    for (const [name, required] of settingsIn(compose)) {
      before.set(name, before.get(name) || required);
    }
    const changed = [
      ...changedServices(compose, base).map((name) => `the service '${name}'`),
      ...(isDeepStrictEqual(compose.rest, base.rest)
        ? []
        : ["networks or volumes"]),
      ...(await changedFiles(version, main)),
    ];
    for (const what of changed) {
      notes.push(
        `main changed ${what} since the version UAT runs. This command leaves ` +
          `that alone: check that it was updated by hand`,
      );
    }
  }
  if (!known) {
    notes.push(
      "UAT doesn't say every commit it runs, so this can't tell whether main " +
        "changed other services since",
    );
  }
  OURS.forEach((service, i) => {
    // The image of migrate isn't kept, so it counts as the api's version.
    const from = composes.get(
      uat[service === "migrate" ? "api" : service].commit,
    );
    const [old, now] = [(from ?? base).ours[i], branch.ours[i]];
    const keys = [...new Set([old, now].flatMap(Object.keys))]
      .filter((key) => !isDeepStrictEqual(old[key], now[key]))
      .sort();
    if (keys.length > 0) {
      notes.push(
        `'${service}' is defined differently than in ` +
          `${from ? "the version UAT runs" : "main"}: ${keys.join(", ")}`,
      );
    }
  });
  for (const [name, required] of settingsIn(branch)) {
    if (settings.has(name)) continue;
    if (required && !before.get(name)) {
      problems.push(`the branch needs the setting ${name} in infra/.env`);
    } else if (required) {
      notes.push(`infra/.env lacks ${name}, as before`);
    } else if (known && !before.has(name)) {
      notes.push(`the new setting ${name} is not in infra/.env: optional`);
    }
  }
  return { problems, notes };
}

// ─── The database ───────────────────────────────────────────────────────────

async function postgres() {
  const found = await containers("postgres");
  if (found.length !== 1 || !found[0].running) {
    stop("UAT's postgres is not running");
  }
  return found[0].id;
}

/** Reads only, and leaves user, password and database name in the container. */
async function query(sql) {
  return docker(
    "UAT's database can't be read",
    ...["exec", "-e", "PGOPTIONS=-c default_transaction_read_only=on"],
    ...[await postgres(), "sh", "-c"],
    'exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"',
    ...["sh", sql],
  );
}
const appliedMigrations = async () =>
  words(await query("SELECT name FROM public.pgmigrations ORDER BY id"));

const time = (name) => Number(name.split("_")[0]);

/**
 * The migrations of a commit, chosen and sorted as node-pg-migrate does: every
 * file that doesn't start with a dot, .sql or not.
 */
async function branchMigrations(commit) {
  const answer = await git(
    `the migrations of ${commit} can't be read`,
    ...["ls-tree", commit, `${MIGRATIONS}/`],
  );
  // Name → the id that git gives to its text.
  const texts = new Map();
  for (const line of answer.split("\n").filter(Boolean)) {
    const [entry, path] = line.split("\t");
    texts.set(path.slice(MIGRATIONS.length + 1), entry.split(" ")[2]);
  }
  const files = [...texts.keys()].filter((file) => !file.startsWith("."));
  return {
    textOf: (name) => texts.get(`${name}.sql`),
    names: files
      .filter((file) => file.endsWith(".sql"))
      .map((file) => file.slice(0, -".sql".length))
      .sort((a, b) => time(a) - time(b) || a.localeCompare(b)),
    others: files.filter((file) => !file.endsWith(".sql")),
  };
}

/** The commits that gave a file another text, newest first, and that text. */
async function historyOf(commit, file) {
  const answer = await git(
    `the history of ${file} can't be read`,
    // -c: also a merge commit, when its text is none of the merged ones.
    ...["log", "--full-history", "-c", "--no-renames", "--raw", "--no-abbrev"],
    ...["--format=%H", commit, "--", file],
  );
  const history = [];
  let current;
  for (const line of answer.split("\n")) {
    if (/^[0-9a-f]{40}$/.test(line)) current = line;
    // The modes, the text of each parent, the new text, and what happened.
    const [, text] = /^:.* ([0-9a-f]{40}) [A-Z]+\t/.exec(line) ?? [];
    if (text && !/^0+$/.test(text)) history.push({ commit: current, text });
  }
  return history;
}

/**
 * For a migration that ran, but not from a version that UAT runs: a later step
 * of that deploy failed, or UAT went back. Which text ran is then unknown. An
 * edit stays in the history for good, so refusing would lock the branch out.
 */
async function warnAbout(commit, name, text) {
  const file = `${MIGRATIONS}/${name}.sql`;
  const history = await historyOf(commit, file);
  const edited = history.some((one) => one.text !== text);
  const commits = history.map((one) => one.commit.slice(0, 12)).join(", ");
  return (
    `${file} already ran on UAT, but the version UAT runs doesn't have it, so ` +
    `this can't tell which text ran. ` +
    (edited
      ? `It was edited: ${commits}. Check that the text that ran is the ` +
        `current one before you run the line. If it isn't, put that text back ` +
        `and make a new migration for the change`
      : `The branch's history has only this text, but a rewritten history ` +
        `hides an edit`)
  );
}

/** Migrations that UAT ran with another text than the branch has. */
async function changedMigrations(commit, branch, applied, uat) {
  const problems = [];
  const commits = RUNNING.map((service) => uat[service].commit);
  const ran = [];
  for (const version of new Set(commits.filter(Boolean))) {
    ran.push((await branchMigrations(version)).textOf);
  }
  const unknown = [];
  for (const name of applied) {
    const texts = ran.map((textOf) => textOf(name)).filter(Boolean);
    if (texts.length === 0) unknown.push(name);
    if (texts.some((text) => text !== branch.textOf(name))) {
      problems.push(
        `${MIGRATIONS}/${name}.sql changed after it ran on UAT: put it back, ` +
          `and make a new migration for the change`,
      );
    }
  }
  if (commits.every(Boolean)) {
    const warnings = [];
    for (const name of unknown) {
      warnings.push(await warnAbout(commit, name, branch.textOf(name)));
    }
    return { problems, warnings };
  }
  const warnings =
    unknown.length > 0
      ? [
          `${unknown.length} migration(s) of UAT's database can't be compared ` +
            `with what ran, because UAT doesn't say every commit it runs. ` +
            `Check that the branch didn't change an old migration`,
        ]
      : [];
  return { problems, warnings };
}

async function migrationProblems({ main, commit }, uat, isBehind) {
  const problems = [];
  const applied = await appliedMigrations();
  const branch = await branchMigrations(commit);
  const merged = await branchMigrations(main);
  const { names: files, others } = branch;
  for (const file of others) {
    problems.push(`${MIGRATIONS}/${file} is not an .sql file`);
  }
  // A branch behind main can lack a migration without having changed anything.
  const spoiled = isBehind
    ? []
    : merged.names.filter(
        (name) => branch.textOf(name) !== merged.textOf(name),
      );
  for (const name of spoiled) {
    problems.push(
      `${name}.sql is not the same as on main: put it back, and make a new ` +
        `migration for the change`,
    );
  }
  const pending = files.filter((name) => !applied.includes(name));
  // Main's text is what counts for the spoiled ones, so that reason is enough.
  const compared = applied.filter((name) => !spoiled.includes(name));
  const changed = await changedMigrations(
    ...[commit, branch, compared.filter((name) => files.includes(name)), uat],
  );
  problems.push(...changed.problems);
  for (const name of compared.filter((name) => !files.includes(name))) {
    problems.push(
      `UAT's database has the migration ${name}, which the branch lacks. If ` +
        `it was renamed, give the file its old name back. If it comes from ` +
        `another branch, merge that branch first, or restore the backup from ` +
        `before it with the owner's OK ` +
        `(docs/sdlc/release-and-deploy.md)`,
    );
  }
  const newest = Math.max(...applied.map(time));
  const newestOnMain = Math.max(...merged.names.map(time));
  // Next to a spoiled one, a new one can be the same migration under another
  // name. Putting it back makes another commit, so the new ones wait for that.
  const added =
    spoiled.length > 0
      ? []
      : pending.filter((name) => !merged.names.includes(name));
  for (const name of pending) {
    const isMerged = merged.names.includes(name);
    if (!isMerged && !added.includes(name)) continue;
    if (!/^\d{13}_[\w-]+$/.test(name)) {
      problems.push(`the migration name ${JSON.stringify(name)} is not valid`);
    } else if (isMerged) {
      if (time(name) < newest) {
        problems.push(
          `the merged migration ${name} is older than one that UAT already ` +
            `has, so it can't run: UAT's backup from before that one must be ` +
            `restored first, with the owner's OK`,
        );
      }
    } else if (time(name) <= newest) {
      // Also an equal number: then the names decide which one comes first.
      problems.push(
        `the migration ${name} is not newer than one that UAT already has: ` +
          `give it a newer number`,
      );
    } else if (!isBehind && time(name) <= newestOnMain) {
      // Production can have main's newest already, and then refuses this one.
      problems.push(
        `the migration ${name} is not newer than one on main: give it a newer number`,
      );
    }
  }
  if (pending.length > 0) {
    try {
      const { hostname } = new URL(settings.get("DATABASE_URL"));
      if (hostname !== "postgres") throw new Error();
    } catch {
      problems.push("DATABASE_URL in infra/.env is not UAT's own postgres");
    }
    problems.push(...(await backupProblems()));
  }
  return { problems, pending, added, warnings: changed.warnings };
}

const backupDir = () => settings.get("UAT_BACKUP_DIR") ?? "";
const size = (bytes) =>
  bytes >= GIB
    ? `${(bytes / GIB).toFixed(1)} GB`
    : `${Math.ceil(bytes / 1024 ** 2)} MB`;

async function backupProblems() {
  const dir = backupDir();
  if (!dir) {
    return ["a migration needs a backup: set UAT_BACKUP_DIR in infra/.env"];
  }
  if (!isAbsolute(dir) || !existsSync(dir) || !statSync(dir).isDirectory()) {
    return ["UAT_BACKUP_DIR in infra/.env is not an existing folder"];
  }
  try {
    accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    return ["UAT_BACKUP_DIR in infra/.env can't be read and written by you"];
  }
  if (!relative(ROOT, realpathSync(dir)).startsWith("..")) {
    return ["UAT_BACKUP_DIR in infra/.env must be outside the repo"];
  }
  // The dump is compressed, so the database's own size is enough, plus some
  // space that the host needs for itself.
  const needed =
    Number(await query("SELECT pg_database_size(current_database())")) + GIB;
  const { bavail, bsize } = statfsSync(dir);
  return bavail * bsize < needed
    ? [
        `the backup needs ${size(needed)} free, and there is ${size(bavail * bsize)}`,
      ]
    : [];
}

const DUMP_NAME = "gctp-uat-backup";

/**
 * Ending 'docker exec' doesn't end the program in the container, and a dump
 * that runs on would block a migration. Only our dumps have this name, and we
 * have the lock, so whatever runs with it is no longer wanted.
 */
async function endOldDump() {
  try {
    await query(
      "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity " +
        `WHERE application_name = '${DUMP_NAME}' ` +
        "AND usename = current_user AND datname = current_database()",
    );
  } catch (error) {
    say(`! the dump may still run in UAT's postgres: ${error.message}`);
  }
}

/** A dump that only the current user can read, and that was read back whole. */
async function backUp(commit) {
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  const file = join(backupDir(), `uat-${stamp}-before-${commit}.dump`);
  const partial = `${file}.partial`;
  const id = await postgres();
  const inPostgres = async (what, command, options) =>
    read(
      ...[what, "docker"],
      [
        ...["exec", "-i", "-e", `PGAPPNAME=${DUMP_NAME}`],
        ...[id, "sh", "-c", command],
      ],
      { ...options, timeout: 60 * MINUTE, canStop: true },
    );
  try {
    const target = openSync(partial, "wx", 0o600);
    try {
      await inPostgres(
        "the backup failed",
        'exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
        { stdout: target },
      );
      fsyncSync(target);
    } finally {
      closeSync(target);
    }
    // --list would read only the start of the file.
    const source = openSync(partial, "r");
    try {
      if (statSync(partial).size === 0) stop("the backup is empty");
      await inPostgres(
        "the backup can't be read back",
        "exec pg_restore -f /dev/null",
        { stdin: source },
      );
    } finally {
      closeSync(source);
    }
    renameSync(partial, file);
  } catch (error) {
    rmSync(partial, { force: true });
    await endOldDump();
    throw error;
  }
  const names = readdirSync(backupDir()).filter((n) =>
    /^uat-.*\.dump$/.test(n),
  );
  const total = names.reduce(
    (sum, name) => sum + statSync(join(backupDir(), name)).size,
    0,
  );
  say(
    `✔ database backed up and read back (${size(statSync(file).size)}). ` +
      `UAT_BACKUP_DIR now has ${names.length} backup(s), ${size(total)}. They ` +
      `hold personal data and are never deleted by this command.`,
  );
}

// ─── One change at a time, and what a kill leaves behind ────────────────────

const journalFile = () => join(stateDir, "change.json");

/** The kernel frees it when this process and the programs it started are gone. */
async function takeLock() {
  mkdirSync(stateDir, { recursive: true });
  lockFd = openSync(join(stateDir, "lock"), "a");
  const { ok, code, error } = await run("flock", ["-n", "3"]);
  if (!ok && code !== 1) stop(`the UAT lock can't be taken: ${error}`);
  if (!ok) stop("another UAT change is running, nothing changed");
}
const isLocked = async (file) =>
  existsSync(file) &&
  (await run("flock", ["-n", "-s", "-E", "9", file, "true"])).code === 9;

/**
 * The change that was started last and didn't end by itself: written just before
 * the first change to UAT, removed when a version is verified.
 */
function readJournal() {
  if (!existsSync(journalFile())) return undefined;
  try {
    const job = JSON.parse(readFileSync(journalFile(), "utf8"));
    // The line is shown as it is, so it must be one of ours.
    const [pnpm, uat, ...args] = job.line.split(" ");
    const ours = `${pnpm} ${uat}` === "pnpm uat" && command(args);
    if (ours && job.old && job.new) return job;
  } catch {
    // Written with a rename, so never half a file.
  }
  return stop(`${journalFile()} can't be read, look at it by hand`);
}
function writeJournal(job) {
  try {
    writeFileSync(`${journalFile()}.new`, JSON.stringify(job, null, 2));
    renameSync(`${journalFile()}.new`, journalFile());
  } catch (error) {
    stop(
      `the change can't be recorded, so this run didn't change UAT: ` +
        hideSettings(error.message),
    );
  }
}

/** What a killed change left: nothing to do, to finish, or changed by hand. */
async function leftBehind(job, uat) {
  if (!job) return "nothing";
  const runs = (version, service) =>
    uat[service].ok && uat[service].image === version[service].image;
  for (const service of RUNNING) {
    const known = [job.old[service].image, job.new[service].image];
    if (!uat[service].containers.every(({ image }) => known.includes(image))) {
      return "nothing"; // someone solved it by hand since
    }
  }
  if (RUNNING.every((service) => runs(job.old, service))) {
    const applied = job.migrations.length > 0 ? await appliedMigrations() : [];
    return job.migrations.some((name) => applied.includes(name))
      ? "migrated"
      : "nothing";
  }
  return RUNNING.every((service) => runs(job.new, service))
    ? "switched"
    : "halfway";
}

function runningProblems(uat) {
  return RUNNING.filter((service) => !uat[service].ok).map((service) => {
    const { length } = uat[service].containers;
    return length > 1
      ? `UAT has ${length} containers for ${service}`
      : `UAT's ${service} is not running`;
  });
}

// ─── The change itself ──────────────────────────────────────────────────────

/**
 * Everything the switch to a version needs: per service the compose file of its
 * own commit (main's when unknown) with exactly its image, and the page that web
 * must serve. Changes nothing that runs.
 */
async function prepare(version) {
  const composes = new Map();
  const up = {};
  for (const service of RUNNING) {
    const { image, commit } = version[service];
    const source = commit ?? "HEAD";
    if (!composes.has(source)) {
      composes.set(source, await exportCommit(source, "infra", MIGRATIONS));
    }
    const dir = composes.get(source);
    // Two images can have the same commit, so this starts the image itself, and
    // not a name.
    const file = join(dir, "..", `${service}.json`);
    const override = {
      services: { [service]: { image, pull_policy: "never" } },
    };
    writeFileSync(file, JSON.stringify(override));
    up[service] = [
      ...composeArgs(dir, ENV_FILE, file),
      ...["up", "-d", "--no-deps", "--no-build", "--force-recreate", service],
    ];
  }
  const page = await docker(
    "the website can't be read from its image",
    ...["run", "--rm", "--pull", "never", "--network", "none"],
    ...["--entrypoint", "cat", version.web.image],
    "/usr/share/nginx/html/index.html",
  );
  if (!mainScript(page)) stop("the website in the new image has no script");
  return { version, up, page };
}
const mainScript = (page) => /src="(\/assets\/[^"]+\.js)"/.exec(page)?.[1];

/** Gives the images that run a name that no newer image takes from them. */
async function keep(version) {
  for (const [service, { image }] of Object.entries(version)) {
    const name = imageName(service, `image-${shortImage(image)}`);
    await docker(`the image of ${service} can't be kept`, "tag", image, name);
  }
}

/** Replaces the three services. Nothing else is recreated: see --no-deps. */
async function switchTo({ up }) {
  for (const service of RUNNING) {
    const { ok, error } = await run("docker", up[service], {
      timeout: 5 * MINUTE,
    });
    if (!ok) return `${service} could not be started: ${error}`;
  }
  return undefined;
}

/** Why UAT doesn't run this version, or nothing when it really does. */
async function verify({ version, page }) {
  let problem;
  const look = async () => {
    const uat = {};
    for (const service of RUNNING) {
      const found = await containers(service);
      if (found.length !== 1) {
        return { problem: `${service} has ${found.length} containers` };
      }
      [uat[service]] = found;
      if (found[0].image !== version[service].image) {
        return { problem: `${service} runs another image`, final: true };
      }
      const { running, restarts } = found[0];
      if (!running || restarts > 2) {
        return { problem: `${service} doesn't stay up`, final: restarts > 2 };
      }
    }
    const get = (path) =>
      run("docker", [
        ...["exec", uat.web.id, "wget", "-qO-", "-T", "5"],
        `http://127.0.0.1${path}`,
      ]);
    if (!/"status":\s*"ok"/.test((await get("/api/health")).out)) {
      return { problem: "the api doesn't answer through web" };
    }
    if ((await get("/")).out.trim() !== page) {
      return { problem: "web serves another version of the website" };
    }
    const script = await get(mainScript(page));
    if (!script.ok || !script.out || /<!doctype html/i.test(script.out)) {
      return { problem: "web doesn't serve the website's script" };
    }
    const seen = RUNNING.map(
      (service) => uat[service].id + uat[service].started,
    );
    return { seen: seen.join() };
  };
  let before;
  let good = 0;
  for (let attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt++) {
    try {
      const { problem: found, final, seen } = await look();
      if (final) return found;
      // Good a few times in a row, without a restart in between.
      good = seen && seen === before ? good + 1 : 0;
      if (good === 2) return undefined;
      before = seen;
      problem = found ?? "the containers keep restarting";
    } catch (error) {
      problem = error.message;
      before = undefined;
    }
    await sleep(RETRY_MS);
  }
  return problem;
}

/**
 * Names the images that were seen running: by their commit, for 'back', and
 * 'latest', for a later compose run by hand.
 */
async function nameVerified(version) {
  for (const [service, { image, commit }] of Object.entries(version)) {
    for (const tag of commit ? [commit, "latest"] : ["latest"]) {
      const name = imageName(service, tag);
      const { ok, error } = await run("docker", ["tag", image, name]);
      if (!ok) say(`! ${name} still names another version: ${error}`);
    }
  }
}

/** They are never deleted here, so somebody has to know that they grow. */
async function reportImages() {
  const ids = new Set();
  for (const service of OURS) {
    const { out } = await run("docker", [
      ...["image", "ls", "--no-trunc", "--format", "{{.ID}}"],
      `${PROJECT}-${service}`,
    ]);
    for (const id of words(out)) ids.add(id);
  }
  if (ids.size === 0) return;
  const { ok, out } = await run("docker", [
    ...["image", "inspect", "--format", "{{.Size}}", ...ids],
  ]);
  if (!ok) return;
  const total = words(out).reduce((sum, bytes) => sum + Number(bytes), 0);
  say(
    `This host keeps ${ids.size} images of UAT, at most ${size(total)}: layers ` +
      `that they share count more than once. This command never deletes them ` +
      `(how to: docs/sdlc/release-and-deploy.md).`,
  );
}

/** The applied migrations after a run, or the error when it stays unreadable. */
async function appliedAfter() {
  for (let attempt = 1; ; attempt++) {
    try {
      return { after: await appliedMigrations() };
    } catch (error) {
      if (attempt === 5) return { unreadable: error.message };
      await sleep(RETRY_MS);
    }
  }
}

async function migrate(job, todo, dir) {
  const file = join(dir, "..", "migrate.json");
  const service = { image: job.migrateImage, pull_policy: "never" };
  writeFileSync(file, JSON.stringify({ services: { migrate: service } }));
  say(`→ running ${todo.length} migration(s)`);
  // No time limit: ending the client wouldn't end the migration.
  const { ok, error } = await run(
    "docker",
    [
      ...composeArgs(dir, ENV_FILE, file),
      ...["run", "--rm", "--no-deps", "-T", "migrate"],
    ],
    { timeout: 0 },
  );
  const { after, unreadable } = await appliedAfter();
  if (unreadable) {
    stop(
      `UNKNOWN whether the database has ${todo.join(", ")}: ${unreadable}\n` +
        `The containers were not touched. Run the same line again.`,
    );
  }
  const missing = todo.filter((name) => !after.includes(name));
  if (ok && missing.length === 0) {
    say("✔ database migrated");
    return;
  }
  const done = todo.filter((name) => after.includes(name));
  if (done.length === 0) rmSync(journalFile(), { force: true });
  stop(
    `the migration failed: ${ok ? `${missing.join(", ")} did not run` : error}\n` +
      (done.length > 0
        ? `The database DOES HAVE ${done.join(", ")}. `
        : "The database has none of the new migrations. ") +
      `The containers were not touched. UAT now:${lines(await describeUat())}`,
  );
}

/** From here on it finishes, or puts the old version back. */
async function carryOut(job, target, previous, dir) {
  const applied = job.migrations.length > 0 ? await appliedMigrations() : [];
  const todo = job.migrations.filter((name) => !applied.includes(name));
  writeJournal(job);
  if (todo.length > 0) await migrate(job, todo, dir);

  const start = Date.now();
  say("→ switching");
  const failure = (await switchTo(target)) ?? (await verify(target));
  const seconds = () => Math.round((Date.now() - start) / 1000);
  if (!failure) {
    await nameVerified(
      job.migrateImage
        ? { ...job.new, migrate: { image: job.migrateImage } }
        : job.new,
    );
    rmSync(journalFile(), { force: true });
    if (interrupted) say("! the interrupt came too late, so this was finished");
    say(
      `✔ UAT runs ${versionText(job.new)}: containers, api and website ` +
        `checked. It was offline for at most ${seconds()} seconds.`,
    );
    await reportImages();
    const old = versionText(job.old);
    if (oneCommit(old) && old !== versionText(job.new)) {
      say(
        `\nTo go back:\n\npnpm uat back ${old} --replaces ${versionText(job.new)}`,
      );
    }
    return;
  }

  say(`✘ ${failure}\n→ putting the old version back`);
  const problem = (await switchTo(previous)) ?? (await verify(previous));
  const database =
    job.migrations.length > 0
      ? `\nThe database keeps the new migration(s): ${job.migrations.join(", ")}`
      : "";
  if (problem) {
    stop(
      `UAT IS BROKEN. The new version failed: ${failure}\n` +
        `Putting the old one back failed too: ${problem}\n` +
        `UAT now:${lines(await describeUat())}${database}\n` +
        `Running the same line again tries the new version once more.`,
    );
  }
  rmSync(journalFile(), { force: true });
  stop(
    `the new version failed: ${failure}\n` +
      `UAT runs the old version again, checked: ${versionText(job.old)}. It was ` +
      `offline for at most ${seconds()} seconds.${database}`,
  );
}

/** Builds the four images from a clean copy of the commit. */
async function build(commit) {
  const dir = await exportCommit(commit, ".");
  const file = join(dir, "..", "build.json");
  // Not yet the name of a version that ran: see nameVerified.
  const names = Object.fromEntries(
    OURS.map((service) => [service, imageName(service, `build-${commit}`)]),
  );
  const services = Object.fromEntries(
    OURS.map((service) => [
      service,
      { image: names[service], build: { labels: { [LABEL]: commit } } },
    ]),
  );
  writeFileSync(file, JSON.stringify({ services }));
  say("→ building; the old version keeps running");
  const { ok, error } = await run(
    "docker",
    [...composeArgs(dir, ENV_FILE, file), "build", ...OURS],
    { timeout: 60 * MINUTE, canStop: true },
  );
  if (interrupted) stop("interrupted, UAT not changed");
  if (!ok) stop(`the build failed, UAT not changed: ${error}`);
  const images = {};
  for (const service of OURS) {
    const image = await docker(
      `the new image of ${service} can't be read`,
      ...["image", "inspect", "--format", "{{.Id}}", names[service]],
    );
    if ((await commitOf(image)) !== commit) {
      stop(`the new image of ${service} doesn't say its commit`);
    }
    images[service] = { image, commit };
  }
  say("✔ built");
  return { dir, images };
}

const versionOf = (uat) =>
  Object.fromEntries(
    RUNNING.map((service) => {
      const { image, commit } = uat[service];
      return [service, { image, commit }];
    }),
  );

/** Finishes the change that a kill stopped. Its line was checked back then. */
async function finish(job) {
  say("→ finishing the change that was stopped halfway");
  await keep(job.old);
  const previous = await prepare(job.old);
  const target = await prepare(job.new);
  const commit = job.new.api.commit;
  await carryOut(
    ...[job, target, previous],
    await exportCommit(commit, "infra", MIGRATIONS),
  );
}

/** A migration goes on in its container after a hard kill, without our lock. */
async function requireNoMigration() {
  const busy = await docker(
    "UAT's migrations can't be read",
    ...["ps", "-q", ...inProject("migrate")],
  );
  if (busy) stop("a migration still runs on UAT. Try again when it's done");
}

/**
 * What a killed run left. We have the lock and no migration runs: no use now.
 * Going back or finishing matters more, so a failure is only mentioned.
 */
function removeLeftovers() {
  const remove = (what, dir, pattern) => {
    try {
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        if (!pattern.test(name)) continue;
        rmSync(join(dir, name), { recursive: true, force: true });
      }
    } catch (error) {
      say(`! leftovers in ${what} stay: ${hideSettings(error.message)}`);
    }
  };
  remove(stateDir, stateDir, /^source-[A-Za-z0-9]{6}$/);
  remove(
    ...["UAT_BACKUP_DIR", backupDir()],
    /^uat-\d{8}T\d{9}Z-before-[0-9a-f]{40}\.dump\.partial$/,
  );
}

/** Stops when another change must be finished first; true when ours was. */
async function resume(line, uat) {
  await requireNoMigration();
  removeLeftovers();
  const job = readJournal();
  const left = await leftBehind(job, uat);
  if (job?.line === line && left !== "nothing") {
    await finish(job);
    return true;
  }
  if (left === "halfway") {
    stop(
      `an earlier change stopped halfway. Finish it first, with:\n\n${job.line}`,
    );
  }
  return false;
}

/** Just before the first change: UAT is still what was approved. */
async function requireSame(uat, applied) {
  const now = await readUat();
  const same =
    runningProblems(now).length === 0 &&
    RUNNING.every((service) => now[service].image === uat[service].image) &&
    isDeepStrictEqual(await appliedMigrations(), applied);
  if (!same) stop("UAT changed in the meantime, so nothing was done");
  if (interrupted) stop("interrupted, UAT not changed");
}

// ─── The three commands ─────────────────────────────────────────────────────

/** Everything about a branch that decides whether it can go to UAT. */
async function examine(branch, uat) {
  const heads = await readGitHub(branch);
  const { main, commit } = heads;
  const problems = runningProblems(uat);
  const behind = await git(
    "the branch can't be compared with main",
    ...["rev-list", "--count", `${commit}..${main}`],
  );
  const isBehind = behind !== "0";
  if (isBehind) {
    problems.push(`the branch is ${behind} commit(s) behind main`);
  }
  const compose = await composeProblems(heads, uat);
  const migrations = await migrationProblems(heads, uat, isBehind);
  const { pending, added, warnings } = migrations;
  problems.push(...compose.problems, ...migrations.problems);
  // Taking in main makes another commit, with checks of its own.
  if (added.length > 0 && !isBehind) {
    problems.push(...(await notReadyToMerge(branch, commit, added)));
  }
  return { commit, notes: compose.notes, warnings, pending, added, problems };
}
const runsCommit = (uat, commit) =>
  RUNNING.every((service) => uat[service].ok && uat[service].commit === commit);

const deployLine = (branch, commit, replaces, migrations) =>
  [
    `pnpm uat deploy ${branch} ${commit} --replaces ${replaces}`,
    ...migrations.map((name) => `--migration ${name}`),
  ].join(" ");

/** What somebody has to look at before the line runs. */
function warn(warnings) {
  if (warnings.length > 0) say(`! Look at this first:${lines(warnings)}\n`);
}

async function check(branch) {
  const uat = await readUat();
  const job = readJournal();
  if (await isLocked(join(stateDir, "lock"))) {
    stop("another UAT change is running");
  }
  await requireNoMigration();
  if ((await leftBehind(job, uat)) === "halfway") {
    stop(
      `an earlier change stopped halfway. Finish it first, with:\n\n${job.line}`,
    );
  }
  const { commit, problems, notes, warnings, pending, added } = await examine(
    branch,
    uat,
  );
  if (runsCommit(uat, commit)) {
    say(`✔ UAT already runs the last commit of ${branch}: ${commit}`);
    return;
  }
  if (await isLocked(join(stateDir, "../gctp-dev-slots/test.lock"))) {
    notes.push(
      "heavy tests are running in a worktree: a build slows them down, so " +
        "better wait until they are done",
    );
  }
  if (problems.length > 0) {
    if (notes.length > 0) say(`Good to know:${lines(notes)}\n`);
    warn(warnings);
    stop(`${branch} can't go to UAT yet:${lines(problems)}`);
  }
  for (const name of added) {
    notes.push(
      `this makes the migration ${name} final: a later change needs a new ` +
        `migration, and going back to the old version doesn't undo it`,
    );
  }
  // A merged one is final already.
  if (pending.length > added.length) {
    notes.push(
      "going back later doesn't undo the merged migration(s): the old version " +
        "then runs on the newer database",
    );
  }
  const replaces = versionText(uat);
  if (!oneCommit(replaces)) {
    notes.push(
      "UAT doesn't run one known version. A failed deploy puts exactly these " +
        "images back, but 'pnpm uat back' can't return to them later",
    );
  }
  if (notes.length > 0) say(`Good to know:${lines(notes)}\n`);
  say(`✔ ${branch} can go to UAT.\n`);
  warn(warnings);
  say("The command, for the owner to approve:\n");
  say(deployLine(branch, commit, replaces, pending));
}

async function deploy(branch, commit, replaces, migrations) {
  await takeLock();
  const uat = await readUat();
  const line = deployLine(branch, commit, replaces, migrations);
  if (await resume(line, uat)) return;
  if (runsCommit(uat, commit)) {
    say(`✔ UAT already runs ${commit}. Nothing changed.`);
    return;
  }

  const found = await examine(branch, uat);
  const problems = [...found.problems];
  if (found.commit !== commit) {
    problems.push(`the branch's last commit is ${found.commit}`);
  }
  if (runningProblems(uat).length === 0 && versionText(uat) !== replaces) {
    problems.push(`UAT runs ${versionText(uat)}`);
  }
  if (!isDeepStrictEqual(found.pending, migrations)) {
    problems.push(
      found.pending.length > 0
        ? `the new migrations are, in this order: ${found.pending.join(", ")}`
        : "the branch has no migration that UAT's database lacks",
    );
  }
  if (problems.length > 0) {
    stop(`UAT not changed:${lines(problems)}`);
  }
  warn(found.warnings);
  const applied = await appliedMigrations();

  const { dir, images } = await build(commit);
  const { migrate: migration, ...next } = images;
  const old = versionOf(uat);
  await keep(old);
  const previous = await prepare(old);
  const target = await prepare(next);
  if (migrations.length > 0) {
    await endOldDump(); // of a run that was killed hard
    await backUp(commit);
  }
  await requireSame(uat, applied);
  await carryOut(
    {
      ...{ line, migrations, old, new: next },
      migrateImage: migration.image,
    },
    ...[target, previous, dir],
  );
}

/** The kept images of a commit that ran, one per service. */
async function keptImages(commit) {
  const kept = {};
  const problems = [];
  for (const service of RUNNING) {
    const answer = await docker(
      "the kept images can't be read",
      ...["image", "ls", "--no-trunc", "--filter", `label=${LABEL}`],
      ...["--format", "{{.Tag}} {{.ID}}", `${PROJECT}-${service}`],
    );
    const named = answer
      .split("\n")
      .map((line) => line.split(" "))
      .filter(([tag, image]) => image && !tag.startsWith("build-"));
    const matches = [];
    for (const image of new Set(named.map(([, id]) => id))) {
      if ((await commitOf(image)) === commit) matches.push(image);
    }
    // Several builds of one commit: the last one that was seen running.
    const last = named.find(([tag]) => tag === commit)?.[1];
    const image = matches.length === 1 ? matches[0] : last;
    if (matches.includes(image)) kept[service] = { image, commit };
    else if (matches.length === 0) {
      problems.push(`there is no kept image of ${service} for ${commit}`);
    } else {
      problems.push(`${matches.length} images of ${service} say ${commit}`);
    }
  }
  if (problems.length > 0) stop(`UAT not changed:${lines(problems)}`);
  return kept;
}

async function back(commit, replaces) {
  await takeLock();
  const uat = await readUat();
  const line = `pnpm uat back ${commit} --replaces ${replaces}`;
  if (await resume(line, uat)) return;
  if (runsCommit(uat, commit)) {
    say(`✔ UAT already runs ${commit}. Nothing changed.`);
    return;
  }
  const problems = runningProblems(uat);
  if (problems.length === 0 && versionText(uat) !== replaces) {
    problems.push(`UAT runs ${versionText(uat)}`);
  }
  if (problems.length > 0) stop(`UAT not changed:${lines(problems)}`);
  const next = await keptImages(commit);
  const applied = await appliedMigrations();
  const { names } = await branchMigrations(commit);
  const newer = applied.filter((name) => !names.includes(name));
  if (newer.length > 0) {
    say(
      `! The database stays as it is, with migrations that this version ` +
        `doesn't know:${lines(newer)}`,
    );
  }
  const old = versionOf(uat);
  await keep(old);
  const previous = await prepare(old);
  const target = await prepare(next);
  await requireSame(uat, applied);
  await carryOut({ line, migrations: [], old, new: next }, target, previous);
}

// ─── Arguments ──────────────────────────────────────────────────────────────

/** See land.mjs: pnpm's arguments come in as JSON strings on our input. */
function pnpmArgs() {
  const input = readFileSync(0, "utf8");
  const string = /"(?:[^"\\]|\\.)*"/g;
  if (input.replace(string, "").trim()) stop("unreadable arguments from pnpm");
  return (input.match(string) ?? []).map((s) => JSON.parse(s));
}

const COMMIT = /^[0-9a-f]{40}$/;
const VERSION = /^([0-9a-f]{40}|api=V,jobs=V,web=V)$/.source.replaceAll(
  "V",
  "([0-9a-f]{40}|image:[0-9a-f]{12})",
);
const isVersion = (text = "") => new RegExp(VERSION).test(text);
const isBranch = (text = "") =>
  /^[A-Za-z0-9][\w./-]*$/.test(text) &&
  !/\.\.|\/\/|\/\.|[./]$|\.lock(\/|$)/.test(text);

/** The command to run, or nothing when the arguments aren't exactly right. */
function command([name, ...args]) {
  if (name === "check" && args.length === 1 && isBranch(args[0])) {
    return () => check(args[0]);
  }
  if (name === "back") {
    const [commit, flag, version, ...rest] = args;
    const valid =
      COMMIT.test(commit) &&
      flag === "--replaces" &&
      isVersion(version) &&
      rest.length === 0;
    return valid ? () => back(commit, version) : undefined;
  }
  if (name === "deploy") {
    const [branch, commit, flag, version, ...rest] = args;
    const migrations = rest.filter((_, i) => i % 2 === 1);
    const valid =
      isBranch(branch) &&
      COMMIT.test(commit) &&
      flag === "--replaces" &&
      isVersion(version) &&
      rest.length % 2 === 0 &&
      rest.every((text, i) => i % 2 === 1 || text === "--migration") &&
      migrations.every((text) => /^\d+_[\w-]+$/.test(text));
    return valid
      ? () => deploy(branch, commit, version, migrations)
      : undefined;
  }
  return undefined;
}

async function main() {
  let args = process.argv.slice(2);
  if (args[0] === "--pnpm-args") args = pnpmArgs();
  const start = command(args);
  if (!start) {
    console.error(
      "usage: pnpm uat check <branch>\n" +
        "       pnpm uat deploy <branch> <full commit> --replaces <version> " +
        "[--migration <name>]...\n" +
        "       pnpm uat back <full commit> --replaces <version>\n" +
        "'pnpm uat check <branch>' prints the exact deploy command",
    );
    return 2;
  }
  await requireMainFolder();
  loadSettings();
  await start();
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  // An unexpected error is a refusal too, never a pass.
  const text =
    error instanceof Stop ? error.message : hideSettings(error.stack);
  console.error(`✘ ${text}`);
  process.exitCode = 1;
} finally {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
}
