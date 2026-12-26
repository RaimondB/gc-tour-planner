// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// `pnpm uat` with real containers, images, git and Postgres: what the stand-ins
// in uat-script.spec.ts can't prove. Run it with `test:uat-command`. It must not
// be able to reach a real UAT on the same host:
// - the script has the project name fixed, so this runs a copy with a random
//   other name, and stops when that name can't be put in;
// - the script gets a `docker` that refuses every call that isn't about that
//   project or its images;
// - the small stack below has its own network and volumes and no ports.

import {
  type ChildProcess,
  execFileSync,
  spawn,
  type StdioOptions,
} from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DockerComposeEnvironment } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * A file of this repo. CI runs this test only for the files that the workflow
 * lists, so a file that the test uses has to be there.
 */
function ours(file: string) {
  const read = (path: string) =>
    readFileSync(
      fileURLToPath(new URL(`../../../../${path}`, import.meta.url)),
      "utf8",
    );
  const workflow = ".github/workflows/uat-command.yml";
  expect(read(workflow), `add ${file} to the paths`).toContain(`- "${file}"\n`);
  return read(file);
}

// These reach this process as well. It has to live on, to remove the stack: see
// interrupt.ts.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {});

const PROJECT = `uat-script-test-${randomBytes(4).toString("hex")}`;
const PASSWORD = "not-the-example-password";
const HEADER =
  "-- SPDX-License-Identifier: GPL-3.0-or-later\n-- Up Migration\n";

const GUARD = `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const [real, project] = [process.env.HOME + "/docker", "${PROJECT}"];
const args = process.argv.slice(2);
const ask = (...a) => spawnSync(real, a, { encoding: "utf8" }).stdout.trim();
const own = (ref) => ref.startsWith(project + "-");
const ids = args.filter((a) => /^[0-9a-f]{64}$/.test(a));
const images = args.filter((a) => /^sha256:[0-9a-f]{64}$/.test(a) || own(a));
const container = (id) =>
  ask("container", "inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}', id) === project;
const image = (ref) => own(ref) ||
  JSON.parse(ask("image", "inspect", "--format", "{{json .RepoTags}}", ref) || "[]").some(own);
const allowed = {
  compose: () => args[1] === "-p" && args[2] === project && args.filter((a) => a === "-p").length === 1,
  ps: () => args.includes("label=com.docker.compose.project=" + project),
  container: () => args[1] === "inspect" && ids.length > 0 && ids.every(container),
  exec: () => ids.length === 1 && container(ids[0]),
  image: () => images.length > 0 && images.every(image),
  run: () => images.length === 1 && image(images[0]),
  tag: () => args.length === 3 && image(args[1]) && own(args[2]),
}[args[0]];
if (!allowed || !allowed()) {
  console.error("GUARD refused: docker " + args.join(" "));
  process.exit(99);
}
// Keeps web from being switched until the test has killed the script.
const { existsSync, writeFileSync } = require("node:fs");
const hold = process.env.HOME + "/hold";
if (existsSync(hold) && args.includes("up") && args.at(-1) === "web") {
  writeFileSync(hold + ".held", "");
  while (existsSync(hold)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  process.exit(98);
}
process.exitCode = spawnSync(real, args, { stdio: "inherit" }).status ?? 1;
`;

const API = `
const { createServer } = require("node:http");
process.on("SIGTERM", () => process.exit(0));
createServer((req, res) => res.end(req.url === "/health" ? '{"status":"ok"}' : "")).listen(3000);
`;
const PAGE = (text: string) =>
  `<!doctype html><title>${text}</title><script src="/assets/app.js"></script>`;

const own = (service: string) => `
    build: { context: .., dockerfile: infra/Dockerfile.${service} }`;
const COMPOSE = `
services:
  postgres:
    image: postgis/postgis:16-3.4
    environment:
      POSTGRES_USER: \${POSTGRES_USER}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
      POSTGRES_DB: \${POSTGRES_DB}
    volumes: ["pgdata:/var/lib/postgresql/data"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U \${POSTGRES_USER}"]
      interval: 1s
      retries: 60
  solver:
    build: ./solver
    init: true
    volumes: ["./osm/regions.sh:/srv/regions.sh:ro"]
  migrate:${own("migrate")}
    depends_on: { postgres: { condition: service_healthy } }
    environment: { DATABASE_URL: "\${DATABASE_URL}" }
    volumes: ["../packages/db/migrations:/migrations:ro"]
  api:${own("api")}
    restart: unless-stopped
    environment: { DATABASE_URL: "\${DATABASE_URL}", LOG_LEVEL: "\${LOG_LEVEL:-info}" }
    depends_on:
      migrate: { condition: service_completed_successfully }
      solver: { condition: service_started }
  jobs:${own("jobs")}
    init: true
    restart: unless-stopped
  web:${own("web")}
    restart: unless-stopped
    depends_on: [api]
volumes:
  pgdata: {}
`;

const FILES: Record<string, string> = {
  "infra/docker-compose.yml": COMPOSE,
  "infra/.env.example": "POSTGRES_USER=gctp\nLOG_LEVEL=info\n",
  ".gitignore": "infra/.env\n",
  "infra/Dockerfile.api":
    'FROM node:22-bookworm-slim\nCOPY api.cjs /\nCMD ["node", "/api.cjs"]\n',
  "infra/Dockerfile.jobs":
    'FROM nginx:1.27-alpine\nCMD ["sleep", "infinity"]\n',
  "infra/Dockerfile.web":
    "FROM nginx:1.27-alpine\nCOPY web /usr/share/nginx/html\n" +
    "COPY infra/nginx.conf /etc/nginx/conf.d/default.conf\n",
  "infra/nginx.conf":
    "server { listen 80; root /usr/share/nginx/html;\n" +
    "  location ^~ /api/ { proxy_pass http://api:3000/; } }\n",
  "infra/solver/Dockerfile":
    'FROM nginx:1.27-alpine\nCMD ["sleep", "infinity"]\n',
  "infra/osm/regions.sh": "true\n",
  "api.cjs": API,
  "web/index.html": PAGE("one"),
  "web/assets/app.js": "console.log(1)",
  "packages/db/migrations/.gitkeep": "",
  "packages/db/migrations/1000000000001_first.sql": `${HEADER}CREATE TABLE first (id int);\n`,
};

// In the written order: one long scenario on one real stack, where each test goes
// on from the version, images and backups the one before it left. A stack per
// test would cost minutes.
const SCENARIO = { timeout: 600_000, shuffle: false };

describe("pnpm uat on a real stack", SCENARIO, () => {
  let top: string;
  let main: string;
  let docker: string;
  let ending = false;
  const started = new Map<ChildProcess, Promise<number | null>>();

  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        ...["-c", "user.name=Test", "-c", "user.email=test@example.org"],
        // The machine's own git settings must not matter.
        ...["-c", "commit.gpgsign=false", "-c", "merge.ff=true"],
        ...args,
      ],
      { cwd: main, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  const real = (...args: string[]) =>
    execFileSync(docker, args, { encoding: "utf8" }).trim();
  const write = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(main, file)), { recursive: true });
      writeFileSync(join(main, file), text);
    }
  };

  /** Pushes a branch from main with these files; main itself stays checked out. */
  function branch(name: string, files: Record<string, string>) {
    git("checkout", "-q", "-b", name);
    write(files);
    git("add", ".");
    git("commit", "-qm", name);
    git("push", "-q", "origin", name);
    const commit = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    return commit;
  }

  /** Starts the script. Not with spawnSync: that would block an interrupt. */
  function start(line: string, stdio: StdioOptions) {
    // A cancelled test runs on until its next step; the stack must stay away.
    if (ending) throw new Error("the test is ending");
    const [, , ...args] = line.split(" ");
    const child = spawn(process.execPath, ["scripts/uat.mjs", ...args], {
      cwd: main,
      env: {
        PATH: `${join(top, "bin")}:${process.env.PATH}`,
        HOME: top, // the guard finds the real docker here
        TMPDIR: top, // what a killed run leaves goes with the rest
        UAT_RETRY_MS: "300",
        // They would win over infra/.env if they reached compose.
        POSTGRES_USER: "wrong",
        COMPOSE_PROJECT_NAME: "wrong",
      },
      stdio,
      timeout: 300_000,
    });
    const text = { stdout: "", stderr: "" };
    child.stdout?.setEncoding("utf8").on("data", (d) => (text.stdout += d));
    child.stderr?.setEncoding("utf8").on("data", (d) => (text.stderr += d));
    const closed = new Promise<number | null>((resolve) =>
      child.on("close", (status) => {
        started.delete(child);
        resolve(status);
      }),
    );
    started.set(child, closed);
    return { child, closed, text };
  }
  async function uat(line: string) {
    const { closed, text } = start(line, ["ignore", "pipe", "pipe"]);
    const status = await closed;
    expect(text.stdout + text.stderr).not.toContain("GUARD refused");
    expect(text.stdout + text.stderr).not.toContain(PASSWORD);
    return { ...text, status };
  }
  /** Asks `check` for the line, as a session does. */
  async function deployLine(name: string) {
    const { stdout, stderr } = await uat(`pnpm uat check ${name}`);
    const line = stdout
      .split("\n")
      .find((l) => l.startsWith("pnpm uat deploy"));
    expect(line, stdout + stderr).toBeDefined();
    return line!;
  }

  /** Service → container id, image and commit. */
  function containers() {
    const format =
      '{{index .Config.Labels "com.docker.compose.service"}} {{.Id}} {{.Image}} ' +
      '{{index .Config.Labels "org.opencontainers.image.revision"}}';
    const ids = real(
      ...[
        "ps",
        "-aq",
        "--filter",
        `label=com.docker.compose.project=${PROJECT}`,
      ],
      ...["--filter", "label=com.docker.compose.oneoff=False"],
    ).split("\n");
    return Object.fromEntries(
      real("container", "inspect", "--format", format, ...ids)
        .split("\n")
        .map((line) => line.split(" "))
        .map(([service, id, image, commit]) => [
          service,
          { id, image, commit },
        ]),
    );
  }
  const untouched = () => {
    const { postgres, solver, migrate } = containers();
    return [postgres.id, solver.id, migrate.id];
  };
  const running = () => {
    const now = containers();
    return ["api", "jobs", "web"].map((service) => now[service].commit);
  };
  const same = (commit: string) => [commit, commit, commit];

  const sql = (query: string, database = "gctp") =>
    real(
      ...["exec", containers().postgres.id, "psql", "-XAtq", "-U", "gctp"],
      ...["-d", database, "-c", query],
    );
  const tables = (database?: string) =>
    sql(
      "SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_tables " +
        "WHERE schemaname = 'public' AND tablename IN ('first', 'second', 'slow', 'half')",
      database,
    );

  let first: ReturnType<typeof untouched>;
  let web: string;

  beforeAll(async () => {
    docker = execFileSync("bash", ["-c", "command -v docker"], {
      encoding: "utf8",
    }).trim();
    top = mkdtempSync(join(tmpdir(), "gctp-uat-test-"));
    main = join(top, "main");
    mkdirSync(join(top, "bin"));
    mkdirSync(join(top, "backups"));
    writeFileSync(join(top, "docker"), `#!/bin/sh\nexec "${docker}" "$@"\n`, {
      mode: 0o755,
    });
    writeFileSync(join(top, "bin/docker"), GUARD, { mode: 0o755 });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", "origin.git"], {
      cwd: top,
    });
    execFileSync("git", ["clone", "-q", "origin.git", "main"], {
      cwd: top,
      stdio: "ignore",
    });
    git("symbolic-ref", "HEAD", "refs/heads/main");

    const script = ours("scripts/uat.mjs");
    const fixed = 'const PROJECT = "gctp";';
    expect(script.split(fixed)).toHaveLength(2);
    write({
      ...FILES,
      "scripts/uat.mjs": script.replace(fixed, `const PROJECT = "${PROJECT}";`),
      "infra/.env":
        `POSTGRES_USER=gctp\nPOSTGRES_PASSWORD=${PASSWORD}\nPOSTGRES_DB=gctp\n` +
        `DATABASE_URL=postgresql://gctp:${PASSWORD}@postgres:5432/gctp\n` +
        `UAT_BACKUP_DIR=${join(top, "backups")}\n`,
      "infra/Dockerfile.migrate": ours("infra/Dockerfile.migrate"),
    });
    git("add", ".");
    git("commit", "-qm", "main");
    git("push", "-q", "origin", "main");

    // As UAT was before this command: built by hand, without a commit label.
    await new DockerComposeEnvironment(
      join(main, "infra"),
      "docker-compose.yml",
    )
      .withProjectName(PROJECT)
      .withEnvironmentFile(join(main, "infra/.env"))
      .withBuild()
      .up();
    first = untouched();
  }, 600_000);

  afterAll(async () => {
    // After an interrupt the script can still run, and what it started after it.
    ending = true;
    if (top) rmSync(join(top, "hold"), { force: true });
    for (const child of started.keys()) child.kill("SIGINT");
    await Promise.all(started.values());
    const lock = join(main ?? "", ".git/gctp-uat/lock");
    if (existsSync(lock)) {
      await new Promise((resolve) =>
        spawn("setsid", ["flock", "-w", "120", lock, "true"]).on(
          "close",
          resolve,
        ),
      );
    }
    if (docker) {
      // setsid: a second Ctrl-C must not reach these.
      const cleanUp = (...args: string[]) =>
        execFileSync("setsid", [docker, ...args], {
          cwd: top,
          env: Object.fromEntries(
            Object.entries(process.env).filter(([k]) => !/^COMPOSE_/.test(k)),
          ),
          encoding: "utf8",
        }).trim();
      // By name, so also a stack that was still starting.
      cleanUp(
        ...["compose", "-p", PROJECT, "down", "--volumes", "--remove-orphans"],
      );
      const images = cleanUp(
        ...["image", "ls", "--format", "{{.Repository}}:{{.Tag}}"],
        ...["--filter", `reference=${PROJECT}-*`],
      )
        .split("\n")
        .filter((name) => name.startsWith(`${PROJECT}-`));
      if (images.length > 0) cleanUp("image", "rm", ...images);
    }
    if (top) rmSync(top, { recursive: true, force: true });
  }, 480_000);

  it("replaces a version without labels, and nothing but our services", async () => {
    web = branch("web", { "web/index.html": PAGE("two") });
    const line = await deployLine("web");
    expect(line).toMatch(
      /--replaces api=image:\w{12},jobs=image:\w{12},web=image:\w{12}$/,
    );
    const { stdout, stderr, status } = await uat(line);
    expect(stderr).toBe("");
    expect(stdout).toContain(`UAT runs ${web}`);
    expect(status).toBe(0);
    expect(running()).toEqual(same(web));
    expect(untouched()).toEqual(first);
    expect((await uat(`pnpm uat check web`)).stdout).toContain("already runs");
  });

  it("reads this repo's own compose file", async () => {
    const files = [
      "infra/docker-compose.yml",
      "infra/osrm/bootstrap.sh",
      "infra/osrm/prep.sh",
    ];
    branch("own", Object.fromEntries(files.map((file) => [file, ours(file)])));
    const { stderr } = await uat("pnpm uat check own");
    expect(stderr).toContain("the branch changes the service 'osrm'");
    expect(stderr).toContain("the branch changes infra/osrm/bootstrap.sh");
    expect(stderr).toContain("the branch needs the setting VITE_API_URL");
    expect(stderr).not.toContain("setting LOG_RETENTION_DAYS");
    expect(stderr).not.toContain("mounts a folder");
  });

  it("puts the old version back when the new one doesn't start", async () => {
    const before = containers();
    branch("broken", { "api.cjs": "process.exit(1)" });
    const { stderr, status } = await uat(await deployLine("broken"));
    expect(stderr).toContain("api doesn't stay up");
    expect(stderr).toContain(`UAT runs the old version again, checked: ${web}`);
    expect(status).toBe(1);
    expect(containers().api.image).toBe(before.api.image);
    expect(running()).toEqual(same(web));
    expect(untouched()).toEqual(first);
  });

  it("keeps running when a migration fails", async () => {
    const before = containers();
    branch("bad-sql", {
      "packages/db/migrations/1000000000002_half.sql": `${HEADER}CREATE TABLE half (id int);\nSELECT 1 / 0;\n`,
    });
    const { stderr, status } = await uat(await deployLine("bad-sql"));
    expect(stderr).toContain("division by zero");
    expect(stderr).toContain("none of the new migrations");
    expect(status).toBe(1);
    expect(containers()).toEqual(before);
    expect(tables()).toBe("first");
  });

  it("backs the database up, then migrates it", async () => {
    sql("INSERT INTO first VALUES (7)");
    const commit = branch("second", {
      "packages/db/migrations/1000000000003_second.sql": `${HEADER}CREATE TABLE second (id int);\n`,
    });
    const line = await deployLine("second");
    expect(line).toContain(
      `--replaces ${web} --migration 1000000000003_second`,
    );
    expect(await uat(line)).toMatchObject({ status: 0, stderr: "" });
    expect(running()).toEqual(same(commit));
    expect(untouched()).toEqual(first);
    expect(tables()).toBe("first,second");

    const file = readdirSync(join(top, "backups")).find((f) =>
      f.endsWith(`-before-${commit}.dump`),
    );
    const backup = join(top, "backups", file!);
    expect(statSync(backup).mode & 0o777).toBe(0o600);
    sql("CREATE DATABASE restored");
    execFileSync(
      docker,
      [
        ...["exec", "-i", containers().postgres.id],
        ...["pg_restore", "-U", "gctp", "-d", "restored", "-t", "first"],
      ],
      { input: readFileSync(backup) },
    );
    expect(tables("restored")).toBe("first");
    expect(sql("SELECT id FROM first", "restored")).toBe("7");
  });

  it("refuses a migration that changed after it ran", async () => {
    branch("edited", {
      "packages/db/migrations/1000000000001_first.sql": `${HEADER}CREATE TABLE first (id bigint);\n`,
      "packages/db/migrations/1000000000003_second.sql": `${HEADER}CREATE TABLE second (id int);\n`,
    });
    const { stderr, status } = await uat("pnpm uat check edited");
    expect(stderr).toContain("1000000000001_first.sql changed after it ran");
    expect(stderr).not.toContain("1000000000003_second.sql changed");
    expect(status).toBe(1);
  });

  it("goes back to kept images, and leaves the database alone", async () => {
    const [now] = running();
    const { stdout, status } = await uat(
      `pnpm uat back ${web} --replaces ${now}`,
    );
    expect(stdout).toContain("1000000000003_second");
    expect(stdout).toContain(`UAT runs ${web}`);
    expect(status).toBe(0);
    expect(running()).toEqual(same(web));
    expect(tables()).toBe("first,second");
    expect(untouched()).toEqual(first);
  });

  it("names the commits of an edited migration that UAT already ran", async () => {
    const file = "packages/db/migrations/1000000000003_second.sql";
    const text = (type: string) =>
      `${HEADER}CREATE TABLE second (id ${type});\n`;
    const commits = [branch("edits", { [file]: text("int") })];
    const once = await uat("pnpm uat check edits");
    expect(once.stdout).toContain(`${file} already ran on UAT`);
    expect(once.stdout).toContain("history has only this text");

    git("checkout", "-q", "edits");
    for (const type of ["bigint", "int"]) {
      write({ [file]: text(type) });
      git("commit", "-qam", `id ${type}`);
      commits.unshift(git("rev-parse", "HEAD"));
    }
    git("push", "-q", "origin", "edits");
    git("checkout", "-q", "main");
    const { stdout, status } = await uat("pnpm uat check edits");
    expect(stdout).toContain(
      `was edited: ${commits.map((commit) => commit.slice(0, 12)).join(", ")}`,
    );
    expect(status).toBe(0);
  });

  it("sees an edit in a merge commit, and no edit in a plain merge", async () => {
    const file = "packages/db/migrations/1000000000003_second.sql";
    const text = (type: string) =>
      `${HEADER}CREATE TABLE second (id ${type});\n`;
    const short = (commit: string) => commit.slice(0, 12);
    const push = async (name: string) => {
      git("push", "-q", "origin", name);
      const commit = git("rev-parse", "HEAD");
      git("checkout", "-q", "main");
      const { stdout, status } = await uat(`pnpm uat check ${name}`);
      expect(status).toBe(0);
      git("checkout", "-q", name);
      return { commit, stdout };
    };
    branch("side", { "side.txt": "side" });

    branch("plain-merge", { [file]: text("int") });
    git("checkout", "-q", "plain-merge");
    git("merge", "-q", "--no-edit", "origin/side");
    const plain = await push("plain-merge");
    git("checkout", "-q", "main");

    const added = branch("merge-edit", { [file]: text("int") });
    git("checkout", "-q", "merge-edit");
    git("merge", "-q", "--no-commit", "--no-ff", "origin/side");
    write({ [file]: text("bigint") });
    git("commit", "-qam", "merge with an edit");
    const edited = await push("merge-edit");
    write({ [file]: text("int") });
    git("commit", "-qam", "put back");
    const back = await push("merge-edit");
    git("checkout", "-q", "main");

    expect(plain.stdout).toContain("history has only this text");
    expect(edited.stdout).toContain(
      `was edited: ${short(edited.commit)}, ${short(added)}.`,
    );
    expect(back.stdout).toContain(
      `was edited: ${short(back.commit)}, ${short(edited.commit)}, ${short(added)}.`,
    );
  });

  /** Kills the script itself, hard, at a chosen moment. */
  async function killWhen(line: string, ready: (out: string) => boolean) {
    const { child, closed, text } = start(line, ["ignore", "pipe", "inherit"]);
    await expect
      .poll(() => ready(text.stdout), { timeout: 120_000 })
      .toBe(true);
    child.kill("SIGKILL");
    await closed;
    expect(existsSync(join(main, ".git/gctp-uat/change.json"))).toBe(true);
  }
  /** Runs the line again until the killed run's own programs have ended. */
  async function again(line: string) {
    let result = await uat(line);
    let refused = 0;
    while (
      /another UAT change is running|migration still runs/.test(result.stderr)
    ) {
      refused++;
      await new Promise((resolve) => setTimeout(resolve, 300));
      result = await uat(line);
    }
    return { ...result, refused };
  }

  it("leaves no dump running after an interrupt", async () => {
    branch("interrupted", {
      "packages/db/migrations/1000000000003_second.sql": `${HEADER}CREATE TABLE second (id int);\n`,
      "packages/db/migrations/1000000000005_never.sql": `${HEADER}SELECT 1;\n`,
    });
    const line = await deployLine("interrupted");
    const before = containers();
    const sessions = (name: string) =>
      sql(
        `SELECT count(*) FROM pg_stat_activity WHERE application_name = '${name}'`,
      );
    // The dump waits for this lock, so it is certainly busy when we interrupt.
    const holder = spawn(docker, [
      ...["exec", "-e", "PGAPPNAME=holder", before.postgres.id],
      ...["psql", "-U", "gctp", "-c"],
      "BEGIN; LOCK TABLE first; SELECT pg_sleep(300)",
    ]);
    try {
      await expect
        .poll(() => sessions("holder"), { timeout: 30_000 })
        .toBe("1");
      const { child, closed, text } = start(line, ["ignore", "ignore", "pipe"]);
      await expect
        .poll(() => sessions("gctp-uat-backup"), { timeout: 120_000 })
        .toBe("1");
      child.kill("SIGINT");
      expect(await closed).toBe(1);
      expect(text.stderr).toContain("the backup failed: interrupted");
      await expect.poll(() => sessions("gctp-uat-backup")).toBe("0");
      expect(sessions("holder")).toBe("1");
    } finally {
      sql(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'holder'",
      );
      holder.kill();
    }
    const files = readdirSync(join(top, "backups"));
    expect(files.filter((file) => file.endsWith(".partial"))).toEqual([]);
    expect(containers()).toEqual(before);
  });

  it("finishes a deploy that was killed during its migration", async () => {
    const commit = branch("slow", {
      "packages/db/migrations/1000000000003_second.sql": `${HEADER}CREATE TABLE second (id int);\n`,
      "packages/db/migrations/1000000000004_slow.sql": `${HEADER}SELECT pg_sleep(4);\nCREATE TABLE slow (id int);\n`,
    });
    const line = await deployLine("slow");
    const busy = () =>
      real(
        ...["ps", "-q", "--filter", "label=com.docker.compose.oneoff=True"],
        ...["--filter", `label=com.docker.compose.project=${PROJECT}`],
      ) !== "";
    await killWhen(line, (out) => out.includes("migration(s)") && busy());
    // The migration still runs, and holds the lock that the script had.
    const { stdout, status, refused } = await again(line);
    expect(refused).toBeGreaterThan(0);
    expect(stdout).toContain("finishing the change that was stopped halfway");
    expect(status).toBe(0);
    expect(running()).toEqual(same(commit));
    expect(tables()).toBe("first,second,slow");
    expect(untouched()).toEqual(first);
  });

  it("finishes a switch that was killed halfway", async () => {
    const [now] = running();
    const line = `pnpm uat back ${web} --replaces ${now}`;
    const hold = join(top, "hold");
    writeFileSync(hold, "");
    await killWhen(line, () => existsSync(`${hold}.held`));
    expect(running()).toEqual([web, now, now]);
    const { stderr } = await uat(line);
    expect(stderr).toContain("another UAT change is running");
    rmSync(hold);
    await expect
      .poll(async () => (await uat("pnpm uat check slow")).stderr, {
        timeout: 60_000,
      })
      .toContain(`Finish it first, with:\n\n${line}`);
    expect(await again(line)).toMatchObject({ status: 0 });
    expect(running()).toEqual(same(web));
    expect(existsSync(join(main, ".git/gctp-uat/change.json"))).toBe(false);
    expect(untouched()).toEqual(first);
  });
});
