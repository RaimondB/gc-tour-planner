// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// `pnpm uat` changes what the owner approved and nothing else. So everything
// that differs from the approved line must stop it before the first change, and
// whatever fails later, UAT ends on the new version or on the old one. Runs the
// real scripts/uat.mjs with the stand-ins of uat-stand-in.mjs; the same on real
// containers is in uat-command/uat-command.spec.ts (`test:uat-command`).

import { fork, spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const repo = fileURLToPath(new URL("../../..", import.meta.url));

const OLD = "a".repeat(40);
const MAIN = "b".repeat(40);
const NEW = "c".repeat(40);
const OTHER = "d".repeat(40);
const SECRET = "the-secret-value";
const FIRST = "1000000000001_first";
const SECOND = "1000000000002_second";
const THIRD = "1000000000003_third";
const SERVICES = ["api", "jobs", "web"] as const;

const image = (letters: string, n: number) =>
  `sha256:${letters}${n}`.padEnd(71, "0");
const perService = <T>(value: (service: string, i: number) => T) =>
  Object.fromEntries(SERVICES.map((s, i) => [s, value(s, i)])) as Record<
    (typeof SERVICES)[number],
    T
  >;
const oldImage = perService((_, i) => image("0", i));
const newImage = perService((_, i) => image("e", i));

const composeFile = () => ({
  name: "gctp",
  networks: { default: null } as object,
  volumes: { pgdata: {} } as object,
  services: {
    postgres: { image: "postgis/postgis:16-3.4" } as Record<string, unknown>,
    osrm: { volumes: ["./osrm/bootstrap.sh:/srv/bootstrap.sh:ro"] },
    solver: { build: { context: "/repo/infra/solver" } },
    migrate: {
      environment: { DATABASE_URL: "${DATABASE_URL}" },
      volumes: [{ type: "bind", source: "/repo/packages/db/migrations" }],
    },
    api: {
      environment: {
        DATABASE_URL: "${DATABASE_URL}",
        LOG_LEVEL: "${LOG_LEVEL:-info}",
      } as Record<string, string>,
      volumes: ["uploads:/srv/uploads"],
    },
    jobs: {},
    web: { build: { args: { VITE_API_URL: "${VITE_API_URL}" } } },
  } as Record<string, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
});

const world = () => ({
  gitDir: "",
  commonDir: "",
  envFile: "",
  branch: "main",
  head: MAIN,
  changed: "",
  github: {
    "refs/heads/main": MAIN,
    "refs/heads/claude/x": NEW,
  } as Record<string, string>,
  /** The open PRs, each at the last commit of its branch unless `head` is set. */
  prs: [{ number: 180, branch: "claude/x" }] as {
    number: number;
    branch: string;
    head?: string;
    /** Where the branch is, when that isn't this repo; null when it's gone. */
    repo?: string | null;
    /** Checks that still run. */
    unfinished?: string[];
    /** What land:check says instead of its reasons. */
    landError?: string;
  }[],
  /** What GitHub answers when it is asked for the PR, when that isn't a list. */
  prAnswer: "",
  commits: [OLD, MAIN, OTHER],
  behind: 0,
  diffs: {} as Record<string, string[]>,
  compose: { default: composeFile() } as Record<
    string,
    ReturnType<typeof composeFile>
  >,
  /** Commit → migration file → what makes its text differ. */
  edits: {} as Record<string, Record<string, string>>,
  /** Migration file → its commits, newest first, each with such a text. */
  history: {} as Record<string, [string, string][]>,
  migrations: Object.fromEntries(
    [OLD, MAIN, NEW, OTHER].map((commit) => [commit, [FIRST]]),
  ),
  applied: [FIRST],
  migrationError: "",
  migrationsBeforeError: 0,
  migrating: "",
  databaseSize: 1000,
  dump: undefined as string | undefined,
  /** Ending a dump in the database fails. */
  dumpStays: false,
  images: Object.fromEntries(
    SERVICES.map((service) => [
      oldImage[service],
      {
        names: [`gctp-${service}:latest`],
        label: OLD as string | undefined,
        commit: OLD,
        broken: false,
        sick: false,
      },
    ]),
  ),
  /** What the build makes, and what is wrong with it. */
  nextImages: { ...newImage, migrate: image("f", 9) },
  next: {} as Record<string, object>,
  containers: {
    ...perService((service) => [
      {
        id: `${service}-0`,
        image: oldImage[service],
        running: true,
        restarts: 0,
        started: "0",
      },
    ]),
    postgres: [
      { id: "pg", image: "pg", running: true, restarts: 0, started: "0" },
    ],
  },
  recreated: [] as string[],
  /** Lock files that another process holds; "ours" is taking the UAT lock. */
  locked: [] as string[],
});
type World = ReturnType<typeof world>;
interface Result {
  status: number | string;
  stdout: string;
  stderr: string;
  calls: string[];
  state: World;
  journal: boolean;
}
interface Options {
  env?: Record<string, string | undefined>;
  at?: number;
  event?: string;
  /** An unexpected error, with its stack, is what the test is about. */
  crash?: boolean;
  changes?: { after: string; merge: object }[];
}

const DEPLOY = `deploy claude/x ${NEW} --replaces ${OLD}`;
const MIGRATE = `${DEPLOY} --migration ${SECOND}`;
const BACK = `back ${NEW} --replaces ${OLD}`;

describe("pnpm uat", { timeout: 60_000 }, () => {
  let top: string;
  let child: ChildProcess;
  let count = 0;
  const waiting = new Map<number, (message: object) => void>();

  beforeAll(() => {
    top = mkdtempSync(join(tmpdir(), "gctp-uat-spec-"));
    child = fork(join(repo, "apps/api/test/uat-stand-in.mjs"), {
      env: {
        ...process.env,
        TMPDIR: top, // what a killed run leaves goes with the rest
        // They would win over infra/.env if they reached compose.
        POSTGRES_USER: "wrong",
        COMPOSE_FILE: "wrong",
        // Only for what asks GitHub.
        GH_TOKEN: "a-token",
      },
    });
    child.on("message", (message: { id: number }) =>
      waiting.get(message.id)?.(message),
    );
    child.on("exit", () => {
      for (const done of waiting.values()) done({ error: "stand-in ended" });
    });
  });
  afterAll(() => {
    child.kill("SIGKILL");
    rmSync(top, { recursive: true, force: true });
  });

  /** A main folder of its own, so that nothing carries over between tests. */
  function mainFolder(env: Options["env"] = {}) {
    const root = mkdtempSync(join(top, "root-"));
    mkdirSync(join(root, "scripts"));
    mkdirSync(join(root, "infra"));
    mkdirSync(join(root, ".git/gctp-uat"), { recursive: true });
    mkdirSync(join(root, ".git/gctp-dev-slots"));
    writeFileSync(join(root, ".git/gctp-uat/lock"), "");
    writeFileSync(join(root, ".git/gctp-dev-slots/test.lock"), "");
    for (const file of ["scripts/uat.mjs", "scripts/land.mjs"]) {
      cpSync(join(repo, file), join(root, file));
    }
    const backups = `${root}-backups`;
    mkdirSync(backups);
    const settings = {
      DATABASE_URL: `postgresql://gctp:${SECRET}@postgres:5432/gctp`,
      VITE_API_URL: "/api",
      UAT_BACKUP_DIR: backups,
      ...env,
    };
    writeFileSync(
      join(root, "infra/.env"),
      Object.entries(settings)
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => `${name}=${value}\n`)
        .join(""),
    );
    writeFileSync(join(root, "infra/.env.example"), "VITE_API_URL=/api\n");
    return { root, backups };
  }

  async function runIn(
    root: string,
    line: string,
    state: World,
    options: Options = {},
  ) {
    const id = ++count;
    const common = join(root, ".git");
    state.commonDir = common;
    state.gitDir ||= common;
    state.envFile = join(root, "infra/.env");
    const answer = new Promise<{ result?: Result; error?: string }>((done) =>
      waiting.set(id, done),
    );
    const { at, event, changes } = options;
    child.send({ id, root, state, args: line.split(" "), at, event, changes });
    const { result, error } = await answer;
    waiting.delete(id);
    if (!result) throw new Error(error);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
    if (!options.crash) expect(result.stderr).not.toMatch(/uat\.mjs\?\d+:/);
    return result;
  }

  async function uat(
    line: string,
    change: (w: World) => void = () => {},
    options: Options = {},
  ) {
    const state = world();
    change(state);
    const { root, backups } = mainFolder(options.env);
    const result = await runIn(root, line, state, options);
    return { ...result, root, backups };
  }

  const images = ({ containers }: World) =>
    SERVICES.map((s) =>
      containers[s].map((c) => (c.running ? c.image : "stopped")),
    );
  const all = (version: Record<string, string>) =>
    SERVICES.map((s) => [version[s]]);
  /** Nothing that runs was touched, nor the names that a compose run uses. */
  function expectUntouched({ state, journal }: Result) {
    expect(state.recreated).toEqual([]);
    expect(journal).toBe(false);
    for (const service of SERVICES) {
      expect(state.images[oldImage[service]].names).toContain(
        `gctp-${service}:latest`,
      );
    }
  }
  const withMigration = (w: World) => (w.migrations[NEW] = [FIRST, SECOND]);
  /** NEW was on UAT before, and its images were kept. */
  const kept = (w: World) => {
    w.commits.push(NEW);
    for (const service of SERVICES) {
      w.images[newImage[service]] = {
        ...w.images[oldImage[service]],
        names: [`gctp-${service}:kept`],
        label: NEW,
        commit: NEW,
      };
    }
  };

  describe("arguments", () => {
    it.each([
      "",
      "check",
      "check claude/x more",
      "check -x",
      "check a..b",
      "check $(id)",
      "status",
      "deploy claude/x",
      `deploy claude/x ${NEW}`,
      `deploy claude/x ${NEW.slice(1)} --replaces ${OLD}`,
      `deploy claude/x ${NEW} --replaces ${OLD.slice(1)}`,
      `deploy claude/x ${NEW} --replaces unknown`,
      `deploy claude/x ${NEW} --replaces api=${OLD}`,
      `deploy claude/x ${NEW} --migration ${SECOND} --replaces ${OLD}`,
      `${DEPLOY} --migration`,
      `${DEPLOY} --migration ../x`,
      `${DEPLOY} --force`,
      `${DEPLOY} --force ${SECOND}`,
      `back ${NEW}`,
      `back claude/x --replaces ${OLD}`,
      `${BACK} --migration ${SECOND}`,
    ])("refuses %j without a call", async (line) => {
      const { status, stderr, calls } = await uat(line);
      expect(stderr).toContain("usage: pnpm uat check <branch>");
      expect(status).toBe(2);
      expect(calls).toEqual([]);
    });
  });

  describe("check", () => {
    it("prints the exact line, and changes nothing", async () => {
      const result = await uat("check claude/x", withMigration);
      expect(result.stdout).toContain(`\npnpm uat ${MIGRATE}\n`);
      expect(result.stdout).toContain(
        `Good to know:\n  - this makes the migration ${SECOND} final: a later ` +
          `change needs a new migration, and going back to the old version ` +
          `doesn't undo it\n`,
      );
      expect(result.status).toBe(0);
      expectUntouched(result);
      expect(
        result.calls.filter((call) =>
          / (tag|build|up|run|pg_dump|rm|stop) /.test(call),
        ),
      ).toEqual([]);
      expect(readdirSync(result.backups)).toEqual([]);
    });

    it("prints a line that deploy accepts", async () => {
      const { stdout } = await uat("check claude/x", withMigration);
      const line = /^pnpm uat (deploy .*)$/m.exec(stdout)![1];
      expect((await uat(line, withMigration)).status).toBe(0);
    });

    it("reads this repo's own migrations", async () => {
      const files = readdirSync(join(repo, "packages/db/migrations"))
        .filter((file) => file !== ".gitkeep") // the stand-in has it always
        .sort();
      const names = files.map((file) => file.replace(/\.sql$/, ""));
      const { stdout, stderr } = await uat("check claude/x", (w) => {
        w.migrations[OLD] = w.migrations[MAIN] = w.migrations[NEW] = files;
        w.applied = names.slice(0, -2);
      });
      expect(stderr).toBe("");
      expect(stdout).toContain(
        `\npnpm uat ${DEPLOY} --migration ${names.at(-2)} --migration ${names.at(-1)}\n`,
      );
    });

    it("says so when UAT already runs the branch", async () => {
      const { stdout, status } = await uat(
        "check claude/x",
        (w) => (w.github["refs/heads/claude/x"] = OLD),
      );
      expect(stdout).toContain("already runs the last commit of claude/x");
      expect(status).toBe(0);
    });

    it("gives all reasons at once", async () => {
      const { stderr, status } = await uat("check claude/x", (w) => {
        w.behind = 2;
        w.applied.push(THIRD);
        w.containers.web[0].running = false;
      });
      expect(stderr).toContain("2 commit(s) behind main");
      expect(stderr).toContain(THIRD);
      expect(stderr).toContain("UAT's web is not running");
      expect(status).toBe(1);
    });

    it("refuses while UAT is being changed", async () => {
      const { stderr, status } = await uat("check claude/x", (w) =>
        w.locked.push("gctp-uat/lock"),
      );
      expect(stderr).toContain("another UAT change is running");
      expect(status).toBe(1);
    });

    it("warns while heavy tests run", async () => {
      const { stdout, status } = await uat(
        "check claude/x",
        (w) => (w.locked = ["test.lock"]),
      );
      expect(stdout).toContain("heavy tests are running");
      expect(status).toBe(0);
    });

    it.each([
      ["has no label", undefined],
      ["has a label that isn't a commit", "latest"],
      ["has a commit that git doesn't know", "9".repeat(40)],
    ])("never guesses the version when web %s", async (_, label) => {
      const change = (w: World) => (w.images[oldImage.web].label = label);
      const { stdout } = await uat("check claude/x", change);
      const version = `api=${OLD},jobs=${OLD},web=image:${oldImage.web.slice(7, 19)}`;
      expect(stdout).toContain(`--replaces ${version}`);
      expect(stdout).toContain("can't return to them later");
      const line = DEPLOY.replace(OLD, version);
      const { state, status } = await uat(line, change);
      expect(images(state)).toEqual(all(newImage));
      expect(status).toBe(0);
    });

    it("names the version per service when they differ", async () => {
      const { stdout } = await uat(
        "check claude/x",
        (w) => (w.images[oldImage.web].label = OTHER),
      );
      expect(stdout).toContain(
        `--replaces api=${OLD},jobs=${OLD},web=${OTHER}`,
      );
    });

    it("resolves a short label, but not one that fits two commits", async () => {
      const short = (w: World) =>
        SERVICES.forEach(
          (s) => (w.images[oldImage[s]].label = OLD.slice(0, 7)),
        );
      expect((await uat("check claude/x", short)).stdout).toContain(DEPLOY);
      const { stdout } = await uat("check claude/x", (w) => {
        short(w);
        w.commits.push(OLD.slice(0, 39) + "b");
      });
      expect(stdout).toContain("--replaces api=image:");
    });

    it.each([
      ["a new optional setting", "NEW_ONE:-", "NEW_ONE is not in infra/.env"],
      ["a setting that was missing before", "GONE", "lacks GONE, as before"],
    ])("mentions %s", async (_, text, message) => {
      const { stdout, status } = await uat("check claude/x", (w) => {
        if (text === "GONE") {
          w.compose.default.services.api.environment.X = "${GONE}";
          return;
        }
        w.compose[NEW] = composeFile();
        w.compose[NEW].services.api.environment.X = `\${${text}}`;
      });
      expect(stdout).toContain(message);
      expect(status).toBe(0);
    });

    it.each([
      ["changed", "postgres"],
      ["added", "extra"],
      ["removed", "gone"],
    ])("mentions a service that main %s since", async (_, name) => {
      const { stdout, status } = await uat("check claude/x", (w) => {
        w.compose[OLD] = composeFile();
        w.compose[OLD].services.postgres = { image: "postgis/postgis:15" };
        w.compose[OLD].services.gone = { image: "gone" };
        w.compose.default.services.extra = { image: "extra" };
      });
      expect(stdout).toContain(`main changed the service '${name}' since`);
      expect(stdout).not.toContain("the service 'solver'");
      expect(stdout).not.toContain("postgis/postgis");
      expect(status).toBe(0);
    });

    it.each([
      ["the version UAT runs", OLD],
      ["main", undefined],
    ])(
      "names what changes in our own services since %s",
      async (since, label) => {
        const { stdout, status } = await uat("check claude/x", (w) => {
          for (const s of SERVICES) w.images[oldImage[s]].label = label;
          w.compose[NEW] = composeFile();
          Object.assign(w.compose[NEW].services.api, {
            ports: ["8080:3000"],
            privileged: true,
          });
          delete w.compose[NEW].services.migrate.volumes;
        });
        const text = (service: string, keys: string) =>
          `'${service}' is defined differently than in ${since}: ${keys}`;
        expect(stdout).toContain(text("api", "ports, privileged"));
        expect(stdout).toContain(text("migrate", "volumes"));
        expect(stdout).not.toContain("'web' is defined differently");
        expect(stdout).not.toContain("8080");
        expect(status).toBe(0);
      },
    );

    it("mentions networks or volumes that main changed since", async () => {
      const { stdout } = await uat("check claude/x", (w) => {
        w.compose[OLD] = composeFile();
        w.compose[OLD].volumes = {};
      });
      expect(stdout).toContain("main changed networks or volumes since");
    });

    it("says so when it can't tell what main changed since", async () => {
      const { stdout } = await uat("check claude/x", (w) => {
        w.images[oldImage.web].label = undefined;
      });
      expect(stdout).toContain(
        "can't tell whether main changed other services",
      );
    });

    const FILE = `packages/db/migrations/${FIRST}.sql`;
    const versions = `api=${OLD},jobs=${OLD},web=${OTHER}`;
    it.each([
      ["the version UAT runs", OLD, OLD, OLD],
      ["one of the versions UAT runs", OTHER, OTHER, versions],
    ])(
      "refuses a migration that differs from %s",
      async (_, from, web, line) => {
        const change = (w: World) => {
          w.images[oldImage.web].label = web;
          w.migrations[OTHER] = [FIRST];
          w.edits[from] = { [`${FIRST}.sql`]: "other text" };
        };
        for (const command of ["check claude/x", DEPLOY.replace(OLD, line)]) {
          const result = await uat(command, change);
          expect(result.stderr).toContain(
            `${FILE} changed after it ran on UAT`,
          );
          expect(result.status).toBe(1);
          expectUntouched(result);
        }
      },
    );

    it("accepts a changed migration that UAT doesn't have yet", async () => {
      const { status } = await uat("check claude/x", (w) => {
        withMigration(w);
        w.migrations[OLD] = [FIRST, SECOND];
        w.edits[NEW] = { [`${SECOND}.sql`]: "other text" };
      });
      expect(status).toBe(0);
    });

    describe("a migration that becomes final", () => {
      const asksGitHub = ({ calls }: Result) =>
        calls.some((call) => /^gh |land\.mjs --check/.test(call));
      const unfinished = (w: World) => (w.prs[0].unfinished = ["build"]);
      /** UAT runs a version of the branch, with its migration. */
      const ran = (w: World) => {
        withMigration(w);
        w.migrations[OLD] = [FIRST, SECOND];
        w.applied = [FIRST, SECOND];
      };

      it("waits for the checks on GitHub, then gets the line", async () => {
        const state = world();
        withMigration(state);
        unfinished(state);
        const { root } = mainFolder();
        const early = await runIn(root, "check claude/x", state);
        expect(early.stderr).toBe(
          `✘ claude/x can't go to UAT yet:\n` +
            `  - the new migration ${SECOND} becomes final on UAT, so PR 180 must be ready to merge first:\n` +
            `      - the check 'build' has not finished\n`,
        );
        expect(early.stdout).not.toContain("final");
        expect(early.status).toBe(1);

        early.state.prs[0].unfinished = [];
        const later = await runIn(root, "check claude/x", early.state);
        expect(later.stderr).toBe("");
        expect(later.stdout).toContain(`\npnpm uat ${MIGRATE}\n`);
      });

      it("names several in one reason", async () => {
        const { stderr } = await uat("check claude/x", (w) => {
          w.migrations[NEW] = [FIRST, SECOND, THIRD];
          unfinished(w);
        });
        expect(stderr).toContain(
          `the new migrations ${SECOND}, ${THIRD} become final on UAT, so PR 180`,
        );
      });

      it("doesn't wait when the branch has no new one", async () => {
        const result = await uat("check claude/x", unfinished);
        expect(result.stdout).toContain(`\npnpm uat ${DEPLOY}\n`);
        expect(asksGitHub(result)).toBe(false);
      });

      it("doesn't wait when UAT already ran it, also for deploy", async () => {
        const change = (w: World) => {
          ran(w);
          unfinished(w);
        };
        const result = await uat("check claude/x", change);
        expect(result.stderr).toBe("");
        expect(result.stdout).toContain(`\npnpm uat ${DEPLOY}\n`);
        expect(result.stdout).not.toContain("final");
        expect((await uat(DEPLOY, change)).status).toBe(0);
      });

      it("refuses an edit after UAT ran it", async () => {
        const { stderr, status } = await uat("check claude/x", (w) => {
          ran(w);
          w.edits[NEW] = { [`${SECOND}.sql`]: "other text" };
        });
        expect(stderr).toBe(
          `✘ claude/x can't go to UAT yet:\n` +
            `  - packages/db/migrations/${SECOND}.sql changed after it ran on UAT: ` +
            `put it back, and make a new migration for the change\n`,
        );
        expect(status).toBe(1);
      });

      it("refuses when UAT has one of another branch", async () => {
        const { stderr, status } = await uat("check claude/x", (w) => {
          w.migrations[NEW] = [FIRST, THIRD];
          w.migrations[OLD] = w.applied = [FIRST, SECOND];
        });
        expect(stderr).toContain(`${SECOND}, which the branch lacks`);
        expect(stderr).toContain("merge that branch first");
        expect(status).toBe(1);
      });

      it("finds the branch's own PR next to one from a fork", async () => {
        const { stdout } = await uat("check claude/x", (w) => {
          withMigration(w);
          const fork = { number: 7, branch: "claude/x", unfinished: ["build"] };
          w.prs.unshift({ ...fork, repo: "someone/gc-tour-planner" });
          w.prs.unshift({ ...fork, repo: null });
        });
        expect(stdout).toContain(`\npnpm uat ${MIGRATE}\n`);
      });

      it("says 'behind' once, and nothing about main's migrations", async () => {
        const result = await uat("check claude/x", (w) => {
          w.behind = 1;
          w.migrations[MAIN] = [FIRST, THIRD];
          w.migrations[NEW] = [FIRST, SECOND];
          unfinished(w);
        });
        expect(result.stderr).toBe(
          "✘ claude/x can't go to UAT yet:\n" +
            "  - the branch is 1 commit(s) behind main\n",
        );
        expect(asksGitHub(result)).toBe(false);
      });

      it("is final already on main, which needs no PR", async () => {
        const change = (w: World) => {
          w.prs = [];
          w.migrations[MAIN] = [FIRST, SECOND];
        };
        const checked = await uat("check main", change);
        expect(checked.stderr).toBe("");
        expect(checked.stdout).toContain(
          "going back later doesn't undo the merged migration(s)",
        );
        expect(checked.stdout).not.toContain("final");
        expect(asksGitHub(checked)).toBe(false);
        const line = /^pnpm uat (deploy main .*)$/m.exec(checked.stdout)![1];
        expect(line).toContain(`--migration ${SECOND}`);
        const { status, state } = await uat(line, change);
        expect(status).toBe(0);
        expect(state.applied).toEqual([FIRST, SECOND]);
      });
    });

    it("says how many migrations it can't compare without a commit", async () => {
      const { stdout, status } = await uat("check claude/x", (w) => {
        for (const s of SERVICES) w.images[oldImage[s]].label = undefined;
      });
      expect(stdout).toContain(
        "1 migration(s) of UAT's database can't be compared",
      );
      expect(stdout).not.toContain(FIRST);
      expect(status).toBe(0);
    });

    it("mentions what main changed in other services since", async () => {
      const { stdout, status } = await uat(
        "check claude/x",
        (w) => (w.diffs[`${OLD}..${MAIN}`] = ["infra/solver/pom.xml"]),
      );
      expect(stdout).toContain("main changed infra/solver/pom.xml since");
      expect(status).toBe(0);
    });
  });

  // For both commands: check gives the reason, deploy refuses with it.
  const branchCompose =
    (change: (file: ReturnType<typeof composeFile>) => void) => (w: World) => {
      w.compose[NEW] = composeFile();
      change(w.compose[NEW]);
    };
  const unfit: [string, (w: World) => void, string, Options["env"]?][] = [
    [
      "run from a worktree",
      (w) => (w.gitDir = "/elsewhere"),
      "not from a worktree",
    ],
    ["run on a branch", (w) => (w.branch = "claude/x"), "is on 'claude/x'"],
    [
      "run with a changed script",
      (w) => (w.changed = " M"),
      "another version of this command",
    ],
    ["run on an old main", (w) => (w.head = OLD), "not on the latest main"],
    [
      "given a branch that GitHub lacks",
      (w) => delete w.github["refs/heads/claude/x"],
      "GitHub has no branch 'claude/x'",
    ],
    [
      "given a branch behind main",
      (w) => (w.behind = 1),
      "1 commit(s) behind main",
    ],
    [
      "used without infra/.env's postgres",
      (w) => (w.containers.postgres = []),
      "postgres is not running",
    ],
    [
      "used while web is down",
      (w) => (w.containers.web[0].running = false),
      "UAT's web is not running",
    ],
    [
      "used while web is gone",
      (w) => (w.containers.web = []),
      "UAT's web is not running",
    ],
    [
      "used while there are two webs",
      (w) => w.containers.web.push({ ...w.containers.web[0], id: "web-9" }),
      "2 containers for web",
    ],
    [
      "used while a migration runs",
      (w) => (w.migrating = "id"),
      "a migration still runs",
    ],
    [
      "given a branch that changes postgres",
      branchCompose((c) => (c.services.postgres.image = "postgis/postgis:17")),
      "changes the service 'postgres'",
    ],
    [
      "given a branch that adds a service",
      branchCompose((c) => (c.services.extra = { image: "x" })),
      "changes the service 'extra'",
    ],
    [
      "given a branch that drops a service",
      branchCompose((c) => delete c.services.osrm),
      "changes the service 'osrm'",
    ],
    [
      "given a branch that changes the networks",
      branchCompose((c) => (c.networks = { default: { internal: true } })),
      "changes networks or volumes",
    ],
    [
      "given a branch that changes the volumes",
      branchCompose((c) => (c.volumes = {})),
      "changes networks or volumes",
    ],
    [
      "given a branch that changes the solver",
      (w) => (w.diffs[`${MAIN}..${NEW}`] = ["infra/solver/src/A.java"]),
      "changes infra/solver/src/A.java",
    ],
    [
      "given a branch that changes a file of osrm",
      (w) => (w.diffs[`${MAIN}..${NEW}`] = ["infra/osrm/bootstrap.sh"]),
      "changes infra/osrm/bootstrap.sh",
    ],
    [
      "given a branch where api mounts the repo",
      branchCompose((c) => c.services.api.volumes.push("./x:/x")),
      "'api' mounts a folder",
    ],
    [
      "given a branch with a new required setting",
      branchCompose((c) => (c.services.api.environment.X = "${NEW_ONE:?}")),
      "needs the setting NEW_ONE",
    ],
    [
      "given a branch without UAT's last migration",
      (w) => w.applied.push(SECOND),
      `has the migration ${SECOND}, which the branch lacks`,
    ],
    [
      "given a migration older than UAT's last",
      (w) => {
        w.migrations[NEW] = [FIRST, SECOND, THIRD];
        w.applied = [FIRST, THIRD];
      },
      `the migration ${SECOND} is not newer than one that UAT already has: ` +
        `give it a newer number`,
    ],
    // The tool sorts equal numbers by name, so either can come first.
    ...["1000000000003_before", "1000000000003_who_sorts_after"].flatMap(
      (name): typeof unfit => [
        [
          `given a new migration with the number of UAT's last, ${name}`,
          (w) => {
            w.migrations[NEW] = [FIRST, THIRD, name];
            w.applied = [FIRST, THIRD];
          },
          `the migration ${name} is not newer than one that UAT already has: ` +
            `give it a newer number`,
        ],
        [
          `given a new migration with the number of main's last, ${name}`,
          (w) => {
            w.migrations[MAIN] = [FIRST, THIRD];
            w.migrations[NEW] = [FIRST, THIRD, name].sort();
          },
          `the migration ${name} is not newer than one on main: give it a newer number`,
        ],
      ],
    ),
    [
      "given a new migration older than main's last, which UAT lacks",
      (w) => {
        w.migrations[MAIN] = [FIRST, THIRD];
        w.migrations[NEW] = [FIRST, SECOND, THIRD];
      },
      `the migration ${SECOND} is not newer than one on main: give it a newer number`,
    ],
    [
      "given a new migration older than the last of both UAT and main",
      (w) => {
        w.migrations[MAIN] = w.migrations[OLD] = w.applied = [FIRST, THIRD];
        w.migrations[NEW] = [FIRST, SECOND, THIRD];
      },
      `the migration ${SECOND} is not newer than one that UAT already has: ` +
        `give it a newer number`,
    ],
    [
      "given a merged migration older than UAT's last",
      (w) => {
        w.migrations[MAIN] = [FIRST, SECOND];
        w.migrations[NEW] = [FIRST, SECOND, THIRD];
        w.applied = [FIRST, THIRD];
      },
      `the merged migration ${SECOND} is older than one that UAT already has, ` +
        `so it can't run: UAT's backup from before that one must be restored ` +
        `first, with the owner's OK`,
    ],
    [
      "given a new migration while a check runs",
      (w) => {
        withMigration(w);
        w.prs[0].unfinished = ["e2e"];
      },
      "PR 180 must be ready to merge first:\n      - the check 'e2e' has not finished",
    ],
    [
      "given a new migration without a PR",
      (w) => {
        withMigration(w);
        w.prs = [];
      },
      `the new migration ${SECOND} becomes final on UAT, so the branch first ` +
        `needs an open PR that is ready to merge`,
    ],
    [
      "given a new migration with only a fork's PR",
      (w) => {
        withMigration(w);
        w.prs[0].repo = "someone/gc-tour-planner";
      },
      "needs an open PR that is ready to merge",
    ],
    [
      "given a new migration and a PR that is ready at another commit",
      (w) => {
        withMigration(w);
        w.prs[0].head = OTHER;
      },
      "\n      - its last commit is no longer the one looked at here",
    ],
    [
      "given a new migration while land:check doesn't work",
      (w) => {
        withMigration(w);
        w.prs[0].landError = "✘ GitHub could not be asked for PR 180: HTTP 502";
      },
      "\n      - 'pnpm land:check 180' failed: GitHub could not be asked for PR 180: HTTP 502",
    ],
    [
      "given a new migration while GitHub's answer is no list",
      (w) => {
        withMigration(w);
        w.prAnswer = '{"message":"Not Found"}';
      },
      "unexpected answer for the branch's PR",
    ],
    ...[true, false].flatMap((onUat): typeof unfit => {
      const merged = (change: (w: World) => void) => (w: World) => {
        w.migrations[MAIN] = [FIRST, SECOND];
        w.migrations[NEW] = [FIRST, SECOND];
        if (onUat) w.migrations[OLD] = w.applied = [FIRST, SECOND];
        w.prs[0].unfinished = ["build"]; // no reason of its own next to this one
        change(w);
      };
      const reason =
        `:\n  - ${SECOND}.sql is not the same as on main: put it back, ` +
        `and make a new migration for the change\n`;
      const when = `a merged migration that UAT ${onUat ? "ran" : "lacks"}`;
      return [
        [
          `given a branch that edits ${when}`,
          merged((w) => (w.edits[NEW] = { [`${SECOND}.sql`]: "other text" })),
          reason,
        ],
        [
          `given a branch that renames ${when}`,
          merged((w) => (w.migrations[NEW] = [FIRST, THIRD])),
          reason,
        ],
        [
          `given a branch that gives an older number to ${when}`,
          merged((w) => (w.migrations[NEW] = ["1000000000000_second", FIRST])),
          reason,
        ],
        [
          `given a branch that deletes ${when}`,
          merged((w) => (w.migrations[NEW] = [FIRST])),
          reason,
        ],
      ];
    }),
    [
      "used without a backup folder",
      withMigration,
      "set UAT_BACKUP_DIR",
      { UAT_BACKUP_DIR: undefined },
    ],
    [
      "used with a missing backup folder",
      withMigration,
      "not an existing folder",
      { UAT_BACKUP_DIR: "/nowhere" },
    ],
    [
      "used with a relative backup folder",
      withMigration,
      "not an existing folder",
      { UAT_BACKUP_DIR: "scripts" },
    ],
    [
      "used with too little space for the backup",
      (w) => {
        withMigration(w);
        w.databaseSize = 1e18;
      },
      "the backup needs",
    ],
    [
      "used with another database server",
      withMigration,
      "not UAT's own postgres",
      { DATABASE_URL: `postgresql://gctp:${SECRET}@elsewhere/gctp` },
    ],
  ];
  /** The one reason, and no other next to it. A "Stop" at once has no list. */
  const expectOnly = (stderr: string, reason: string) => {
    expect(stderr).toContain(reason);
    const listed = stderr.match(/\n {2}- /g) ?? [];
    expect(listed.length, stderr).toBe(
      /yet:|not changed:/.test(stderr) ? 1 : 0,
    );
  };
  it.each(unfit)("refuses when %s", async (_, change, reason, env) => {
    const checked = await uat("check claude/x", change, { env });
    expectOnly(checked.stderr, reason);
    expect(checked.stdout).not.toContain("pnpm uat deploy");
    expect(checked.status).toBe(1);
    const pending = world();
    change(pending);
    const names = pending.migrations[NEW].filter(
      (m) => !pending.applied.includes(m),
    );
    const line = [DEPLOY, ...names.map((m) => `--migration ${m}`)].join(" ");
    const deployed = await uat(line, change, { env });
    expectOnly(deployed.stderr, reason);
    expect(deployed.status).toBe(1);
    expectUntouched(deployed);
    expect(deployed.calls.join()).not.toMatch(/ build | up |pg_dump/);
  });

  // The migration tool would run it, as JavaScript.
  it("refuses a migration that isn't an .sql file", async () => {
    const { stderr, status } = await uat(
      "check claude/x",
      (w) => (w.migrations[NEW] = [FIRST, `${SECOND}.js`]),
    );
    expect(stderr).toContain(`${SECOND}.js is not an .sql file`);
    expect(status).toBe(1);
  });

  it("refuses a backup folder inside the repo, also through a link", async () => {
    const { root } = mainFolder();
    const link = join(top, "link");
    symlinkSync(join(root, "infra"), link);
    writeFileSync(
      join(root, "infra/.env"),
      `DATABASE_URL=postgresql://postgres/x\nVITE_API_URL=/api\nUAT_BACKUP_DIR=${link}\n`,
    );
    const state = world();
    withMigration(state);
    const { stderr } = await runIn(root, MIGRATE, state);
    expect(stderr).toContain("must be outside the repo");
  });

  describe("deploy", () => {
    it.each([
      [
        "another commit",
        (w: World) => (
          (w.github["refs/heads/claude/x"] = OTHER),
          (w.migrations[OTHER] = [FIRST])
        ),
        DEPLOY,
        `last commit is ${OTHER}`,
      ],
      [
        "another running version",
        () => {},
        DEPLOY.replace(OLD, OTHER),
        `UAT runs ${OLD}`,
      ],
      [
        "a migration it doesn't name",
        withMigration,
        DEPLOY,
        `in this order: ${SECOND}`,
      ],
      [
        "a migration that isn't there",
        () => {},
        MIGRATE,
        "no migration that UAT's database lacks",
      ],
      [
        "migrations in another order",
        (w: World) => (w.migrations[NEW] = [FIRST, SECOND, THIRD]),
        `${DEPLOY} --migration ${THIRD} --migration ${SECOND}`,
        `in this order: ${SECOND}, ${THIRD}`,
      ],
    ])("refuses %s", async (_, change, line, reason) => {
      const result = await uat(line, change);
      expect(result.stderr).toContain(reason);
      expect(result.status).toBe(1);
      expectUntouched(result);
    });

    it("replaces the three services, checked and labelled", async () => {
      const { state, status, stdout, stderr, journal } = await uat(DEPLOY);
      expect(stderr).toBe("");
      expect(status).toBe(0);
      expect(images(state)).toEqual(all(newImage));
      expect(state.recreated).toEqual(["api", "web", "jobs"]);
      for (const service of SERVICES) {
        expect(state.images[newImage[service]]).toMatchObject({
          label: NEW,
          names: [
            `gctp-${service}:build-${NEW}`,
            `gctp-${service}:${NEW}`,
            `gctp-${service}:latest`,
          ],
        });
        expect(state.images[oldImage[service]].names).toEqual([
          `gctp-${service}:image-${oldImage[service].slice(7, 19)}`,
        ]);
      }
      expect(stdout).toContain(`pnpm uat back ${OLD} --replaces ${NEW}`);
      expect(journal).toBe(false);
    });

    it("says how many images are kept", async () => {
      const { stdout, state } = await uat(DEPLOY);
      expect(stdout).toContain("keeps 7 images of UAT, at most 7.0 GB");
      expect(Object.keys(state.images)).toHaveLength(7);
    });

    it("backs up, migrates and only then switches", async () => {
      const { state, status, calls, backups } = await uat(
        MIGRATE,
        withMigration,
      );
      expect(status).toBe(0);
      expect(state.applied).toEqual([FIRST, SECOND]);
      const order = [
        " build ",
        "pg_terminate_backend", // a dump that a killed run left
        "pg_dump",
        "pg_restore",
        " run --rm --no-deps",
        " up ",
      ];
      const found = order.map((part) =>
        calls.findIndex((c) => c.includes(part)),
      );
      expect(found).toEqual([...found].sort((a, b) => a - b));
      const [file, ...more] = readdirSync(backups);
      expect(more).toEqual([]);
      expect(file).toMatch(/^uat-\d{8}T\d{9}Z-before-c{40}\.dump$/);
      expect(statSync(join(backups, file)).mode & 0o777).toBe(0o600);
    });

    it("changes nothing when UAT already runs the commit", async () => {
      const { state, stdout, status } = await uat(
        `deploy claude/x ${OLD} --replaces ${OTHER}`,
      );
      expect(stdout).toContain(`already runs ${OLD}. Nothing changed`);
      expect(state.recreated).toEqual([]);
      expect(status).toBe(0);
    });

    it("refuses while another change runs", async () => {
      const result = await uat(DEPLOY, (w) => (w.locked = ["ours"]));
      expect(result.stderr).toContain("another UAT change is running");
      expectUntouched(result);
    });

    it.each([
      [
        "another version",
        {
          containers: {
            ...world().containers,
            web: [{ ...world().containers.web[0], image: oldImage.api }],
          },
        },
      ],
      ["another migration", { applied: [FIRST, SECOND] }],
    ])("stops when UAT gets %s during the build", async (_, merge) => {
      const result = await uat(DEPLOY, undefined, {
        changes: [{ after: " build ", merge }],
      });
      expect(result.stderr).toContain("UAT changed in the meantime");
      expectUntouched(result);
    });

    it("says UAT is unchanged when it can't record the change", async () => {
      const { root } = mainFolder();
      // Fails as a full disk does: this name can't be written.
      mkdirSync(join(root, ".git/gctp-uat/change.json.new"));
      const result = await runIn(root, DEPLOY, world());
      expect(result.stderr).toContain(
        "the change can't be recorded, so this run didn't change UAT",
      );
      expect(result.status).toBe(1);
      expectUntouched(result);
    });

    it("stops on an interrupt just before the first change", async () => {
      const { calls } = await uat(DEPLOY);
      const at = calls.findIndex((call) => call.includes(" up "));
      const result = await uat(DEPLOY, undefined, { at, event: "interrupt" });
      expect(result.stderr).toContain("interrupted, UAT not changed");
      expect(result.status).toBe(1);
      expectUntouched(result);
    });

    it.each([false, true])(
      "ends its dump in UAT's database on an interrupt (fails: %s)",
      async (dumpStays) => {
        const change = (w: World) => {
          withMigration(w);
          w.dumpStays = dumpStays;
        };
        const { calls } = await uat(MIGRATE, change);
        const at = calls.findIndex((call) => call.includes("pg_dump")) + 1;
        const result = await uat(MIGRATE, change, { at, event: "interrupt" });
        expect(
          result.calls.slice(at).filter((c) => c.includes("pg_terminate")),
        ).toHaveLength(1);
        const warning = "the dump may still run in UAT's postgres";
        expect(result.stdout.includes(warning)).toBe(dumpStays);
        expect(result.stderr).toContain("the backup failed: interrupted");
        expectUntouched(result);
      },
    );

    it("stops when a new image has another commit in its label", async () => {
      const result = await uat(DEPLOY, (w) => {
        w.next = { web: { label: OTHER } };
      });
      expect(result.stderr).toContain("web doesn't say its commit");
      expectUntouched(result);
    });

    it("goes back when another image runs than the one it started", async () => {
      const { stderr, state } = await uat(DEPLOY, undefined, {
        changes: [
          {
            after: "--force-recreate jobs",
            merge: {
              containers: {
                ...world().containers,
                ...perService((service) => [
                  {
                    ...world().containers.api[0],
                    id: `by-hand-${service}`,
                    image: (service === "jobs" ? oldImage : newImage)[
                      service as "jobs"
                    ],
                  },
                ]),
              },
            },
          },
        ],
      });
      expect(stderr).toContain("jobs runs another image");
      expect(images(state)).toEqual(all(oldImage));
    });

    // What `changes` puts there after the first good look at the new version.
    const afterOneLook = (jobs: object) => ({
      changes: [
        {
          after: "/assets/app.js",
          merge: {
            containers: {
              ...world().containers,
              ...perService((service) => [
                {
                  ...world().containers.api[0],
                  id: `new-${service}`,
                  image: newImage[service as "jobs"],
                  ...(service === "jobs" ? jobs : {}),
                },
              ]),
            },
          },
        },
      ],
    });
    it("goes back when the new version stops after one good look", async () => {
      const { stderr, state } = await uat(
        DEPLOY,
        undefined,
        afterOneLook({ running: false }),
      );
      expect(stderr).toContain("jobs doesn't stay up");
      expect(images(state)).toEqual(all(oldImage));
    });

    it("starts counting its looks again after a restart", async () => {
      const looks = ({ calls }: Result) =>
        calls.filter((call) => call.includes("/api/health")).length;
      expect(looks(await uat(DEPLOY))).toBe(3);
      const restarted = await uat(DEPLOY, undefined, afterOneLook({}));
      expect(restarted.status).toBe(0);
      expect(looks(restarted)).toBe(4);
    });

    it.each(["", "a comple"])("stops when the dump is %j", async (dump) => {
      const result = await uat(MIGRATE, (w) => {
        withMigration(w);
        w.dump = dump;
      });
      expect(result.stderr).toMatch(/backup is empty|can't be read back/);
      expect(result.state.applied).toEqual([FIRST]);
      expect(readdirSync(result.backups)).toEqual([]);
      expectUntouched(result);
    });

    it.each([
      ["api", { broken: true }, "api doesn't stay up"],
      ["jobs", { broken: true }, "jobs doesn't stay up"],
      ["api", { sick: true }, "the api doesn't answer through web"],
      ["web", { stale: true }, "another version of the website"],
      ["web", { lostScript: true }, "doesn't serve the website's script"],
    ])(
      "puts the old version back when %s is %j",
      async (service, fault, reason) => {
        const { state, stderr, status, journal } = await uat(MIGRATE, (w) => {
          withMigration(w);
          w.next = { [service]: fault };
        });
        expect(stderr).toContain(reason);
        expect(stderr).toContain(`runs the old version again, checked: ${OLD}`);
        expect(stderr).toContain(`keeps the new migration(s): ${SECOND}`);
        expect(status).toBe(1);
        expect(images(state)).toEqual(all(oldImage));
        expect(state.images[oldImage.web].names).toContain("gctp-web:latest");
        expect(journal).toBe(false);
      },
    );

    it("doesn't guess when the database can't be read after a migration", async () => {
      const { state, stderr } = await uat(MIGRATE, withMigration, {
        changes: [
          {
            after: " run --rm --no-deps",
            merge: { containers: { ...world().containers, postgres: [] } },
          },
        ],
      });
      expect(stderr).toContain(`UNKNOWN whether the database has ${SECOND}`);
      expect(state.recreated).toEqual([]);
    });

    // An earlier build of the commit already runs in two of the services.
    const partly = (w: World) => {
      w.commits.push(NEW);
      for (const service of ["api", "jobs"] as const) {
        w.images[oldImage[service]].label = NEW;
        w.images[oldImage[service]].names.push(`gctp-${service}:${NEW}`);
      }
    };
    const OVER = DEPLOY.replace(OLD, `api=${NEW},jobs=${NEW},web=${OLD}`);

    it("puts exactly the old images back, not others of the same commit", async () => {
      const { state, stderr } = await uat(OVER, (w) => {
        partly(w);
        w.next = { web: { broken: true } };
      });
      expect(stderr).toContain("runs the old version again, checked");
      expect(images(state)).toEqual(all(oldImage));
    });

    // The version that runs doesn't have the migration: which text ran is unknown.
    describe("after a deploy that failed after its migration", () => {
      const file = `packages/db/migrations/${SECOND}.sql`;

      /** Checks and deploys the next commit; returns what both say to look at. */
      async function next(change: (w: World) => void) {
        const { state, root } = await uat(MIGRATE, (w) => {
          withMigration(w);
          w.next = { api: { broken: true } };
        });
        expect(images(state)).toEqual(all(oldImage));
        expect(state.applied).toEqual([FIRST, SECOND]);
        state.next = {};
        state.github["refs/heads/claude/x"] = OTHER;
        state.migrations[OTHER] = [FIRST, SECOND];
        change(state);

        const line = `deploy claude/x ${OTHER} --replaces ${OLD}`;
        const check = await runIn(root, "check claude/x", state);
        expect(check.stderr).toBe("");
        const [, warning] =
          /\n(! Look at this first:.*)\n\nThe command, [^\n]*\n\n(.*)\n$/s.exec(
            check.stdout,
          ) ?? [];
        expect(warning, check.stdout).toBeDefined();
        expect(check.stdout.endsWith(`\n\npnpm uat ${line}\n`)).toBe(true);

        const deploy = await runIn(root, line, check.state);
        expect(deploy.stderr).toBe("");
        expect(deploy.stdout).toContain(warning);
        expect(images(deploy.state)).toEqual(all(newImage));
        expect(deploy.state.applied).toEqual([FIRST, SECOND]);
        return warning;
      }

      it("goes on when the next commit leaves the migration alone", async () => {
        const warning = await next(() => {});
        expect(warning).toContain(`${file} already ran on UAT`);
        expect(warning).toContain("history has only this text");
      });

      // These keep two texts for good, so refusing would lock the branch out.
      it.each<[string, string, [string, string][]]>([
        [
          "edited before it came to UAT",
          "B",
          [
            [NEW, "B"],
            [MAIN, ""],
          ],
        ],
        [
          "edited and put back",
          "",
          [
            [OTHER, ""],
            [NEW, "B"],
            [MAIN, ""],
          ],
        ],
      ])(
        "names the commits when it was %s, and goes on",
        async (_, text, history) => {
          const warning = await next((w) => {
            w.edits[OTHER] = { [`${SECOND}.sql`]: text };
            w.history[file] = history;
          });
          const commits = history.map(([commit]) => commit.slice(0, 12));
          expect(warning).toContain(`${file} already ran on UAT`);
          expect(warning).toContain(`was edited: ${commits.join(", ")}`);
          expect(warning).toContain("put that text back and make a new");
        },
      );

      it("also warns when check refuses for another reason", async () => {
        const { stdout, status } = await uat("check claude/x", (w) => {
          withMigration(w);
          w.applied.push(SECOND);
          w.behind = 1;
        });
        expect(stdout).toContain(`${file} already ran on UAT`);
        expect(stdout).not.toContain("The command, for the owner to approve");
        expect(status).toBe(1);
      });

      it("names the choices when the next commit lacks the migration", async () => {
        const { stderr, status } = await uat("check claude/x", (w) =>
          w.applied.push(SECOND),
        );
        expect(stderr).toContain(`${SECOND}, which the branch lacks`);
        expect(stderr).toContain("give the file its old name back");
        expect(stderr).toContain("merge that branch first, or restore");
        expect(status).toBe(1);
      });
    });

    it("goes back to the build that ran, not to one that failed", async () => {
      const first = await uat(DEPLOY);
      const { root } = first;
      expect(images(first.state)).toEqual(all(newImage));
      const goBack = `back ${OLD} --replaces ${NEW}`;
      const second = await runIn(root, goBack, first.state);
      expect(second.status).toBe(0);
      const { state } = second;
      state.nextImages = {
        ...perService((_, i) => image("7", i)),
        migrate: image("7", 9),
      };
      state.next = { api: { broken: true } };
      const third = await runIn(root, DEPLOY, state);
      expect(third.stderr).toContain("runs the old version again, checked");
      expect(images(third.state)).toEqual(all(oldImage));
      const { status, state: after } = await runIn(root, BACK, third.state);
      expect(status).toBe(0);
      expect(images(after)).toEqual(all(newImage));
    });

    it("says what runs when the old version doesn't start either", async () => {
      const { stderr, status } = await uat(DEPLOY, (w) => {
        w.next = { api: { broken: true } };
        w.images[oldImage.api].broken = true;
      });
      expect(stderr).toContain("UAT IS BROKEN");
      expect(stderr).toContain(`api: ${OLD}, NOT running`);
      expect(stderr).toContain(`web: ${OLD}, running`);
      expect(status).toBe(1);
    });

    it.each([
      [0, "none of the new migrations", [FIRST]],
      [1, `DOES HAVE ${SECOND}`, [FIRST, SECOND]],
    ])(
      "leaves the containers when a migration fails after %i",
      async (n, text, applied) => {
        const { state, stderr, status } = await uat(
          `${MIGRATE} --migration ${THIRD}`,
          (w) => {
            w.migrations[NEW] = [FIRST, SECOND, THIRD];
            w.migrationsBeforeError = n;
            w.migrationError = `can't connect to postgresql://gctp:${SECRET}@postgres`;
          },
        );
        expect(stderr).toContain(text);
        expect(stderr).toContain("<setting>");
        expect(state.applied).toEqual(applied);
        expect(state.recreated).toEqual([]);
        expect(status).toBe(1);
      },
    );
  });

  it("hides the parts of an address in the error of a program", async () => {
    const { stderr } = await uat(
      MIGRATE,
      (w) => {
        withMigration(w);
        w.migrationError = "no route to db.example.org for some-user (a-token)";
      },
      { env: { X_URL: "https://some-user@db.example.org:99/?key=a-token" } },
    );
    expect(stderr).toContain("no route to <setting> for <setting> (<setting>)");
  });

  describe("back", () => {
    it("switches to the kept images, and leaves the database alone", async () => {
      const { state, status, stdout, calls } = await uat(BACK, (w) => {
        kept(w);
        w.applied.push(SECOND);
      });
      expect(status).toBe(0);
      expect(images(state)).toEqual(all(newImage));
      expect(state.applied).toEqual([FIRST, SECOND]);
      expect(stdout).toContain(`doesn't know:\n  - ${SECOND}`);
      expect(calls.join()).not.toMatch(/ build |pg_dump| migrate$|ls-remote/);
    });

    it.each([
      [
        "an image is gone",
        (w: World) => void delete w.images[newImage.web],
        "no kept image of web",
      ],
      [
        "an image has another label",
        (w: World) => void (w.images[newImage.api].label = OTHER),
        "no kept image of api",
      ],
      [
        "two images say the commit",
        (w: World) =>
          void (w.images[image("9", 9)] = {
            ...w.images[newImage.api],
            names: ["gctp-api:other"],
          }),
        `2 images of api say ${NEW}`,
      ],
      [
        "UAT runs another version",
        (w: World) =>
          SERVICES.forEach((s) => (w.images[oldImage[s]].label = OTHER)),
        `UAT runs ${OTHER}`,
      ],
      [
        "run from a worktree",
        (w: World) => void (w.gitDir = "/elsewhere"),
        "not from a worktree",
      ],
    ])("refuses when %s", async (_, change, reason) => {
      const result = await uat(BACK, (w) => {
        kept(w);
        change(w);
      });
      expect(result.stderr).toContain(reason);
      expect(result.status).toBe(1);
      expectUntouched(result);
    });

    const keptName = `gctp-api:image-${oldImage.api.slice(7, 19)}`;
    it("keeps the images that it replaces", async () => {
      const { state } = await uat(BACK, kept);
      expect(state.images[oldImage.api].names).toContain(keptName);
    });

    it("keeps them also when it finishes a killed run", async () => {
      const { calls } = await uat(BACK, kept);
      const at = calls.findIndex((call) => call.endsWith(" web")) + 1;
      const { state, root } = await uat(BACK, kept, {
        at,
        event: "kill-before",
      });
      const old = state.images[oldImage.api];
      old.names = old.names.filter((name) => name !== keptName);
      const again = await runIn(root, BACK, state);
      expect(again.status).toBe(0);
      expect(again.state.images[oldImage.api].names).toContain(keptName);
    });

    it("doesn't take a build that failed for a kept image", async () => {
      const { root, state } = await uat(DEPLOY, (w) => {
        w.next = { api: { broken: true } };
      });
      expect(images(state)).toEqual(all(oldImage));
      const { stderr, status } = await runIn(root, BACK, state);
      expect(stderr).toContain(`there is no kept image of api for ${NEW}`);
      expect(status).toBe(1);
    });

    it("stops when UAT was changed just before the switch", async () => {
      const result = await uat(BACK, kept, {
        changes: [
          { after: "--entrypoint cat", merge: { applied: [FIRST, SECOND] } },
        ],
      });
      expect(result.stderr).toContain("UAT changed in the meantime");
      expect(result.status).toBe(1);
      expect(result.state.recreated).toEqual([]);
      expect(result.journal).toBe(false);
    });

    it("changes nothing when UAT already runs that version", async () => {
      const { state, stdout } = await uat(`back ${OLD} --replaces ${NEW}`);
      expect(stdout).toContain("Nothing changed");
      expect(state.recreated).toEqual([]);
    });

    it("puts the current version back when the older one fails", async () => {
      const { state, stderr } = await uat(BACK, (w) => {
        kept(w);
        w.images[newImage.api].broken = true;
      });
      expect(stderr).toContain(`old version again, checked: ${OLD}`);
      expect(images(state)).toEqual(all(oldImage));
    });
  });

  // Every call of a whole run, one by one.
  describe.each([
    ["deploy", MIGRATE, withMigration],
    ["back", BACK, kept],
  ])("at every point of a %s", (_, line, change) => {
    // In parts, because a busy machine needs a few times longer for them.
    const parts = (events: string[]) =>
      events.flatMap((event) => [0, 1].map((part) => [event, part] as const));
    const eachCall = async (
      [event, part]: readonly [string, number],
      test: (
        result: Result & { root: string },
        call: string,
      ) => Promise<void> | void,
    ) => {
      const { calls } = await uat(line, change);
      expect(calls.length).toBeGreaterThan(50);
      for (let at = 1 + part; at <= calls.length; at += 2) {
        const call = `${event} at ${at}: ${calls[at - 1]}`;
        const result = await uat(line, change, { at, event });
        try {
          await test(result, call);
        } catch (error) {
          throw new Error(`${call}\n${result.stdout}${result.stderr}`, {
            cause: error,
          });
        }
      }
    };
    const expectWhole = ({ state, status }: Result) => {
      expect(images(state)).toEqual(all(status === 0 ? newImage : oldImage));
      if (status === 0) expect(state.applied).toEqual(state.migrations[NEW]);
    };
    /** The same line finishes it: nothing halfway, no migration twice. */
    const expectFinished = async (result: Result & { root: string }) => {
      const again = await runIn(result.root, line, result.state);
      expect(again.stderr).toBe("");
      expect(again.status).toBe(0);
      expectWhole(again);
      expect(again.journal).toBe(false);
      const left = readdirSync(join(result.root, ".git/gctp-uat"));
      expect(left).toEqual(["lock"]);
    };

    it.each(parts(["fail", "fail-after"]))(
      "ends on one whole version (%s, part %i)",
      async (...part) => {
        await eachCall(part, (result) => {
          expectWhole(result);
          if (result.status === 0) return;
          expect(result.status).toBe(1);
          const migrated = result.state.applied.includes(SECOND);
          if (migrated) expect(result.stderr).toContain(SECOND);
          expect(result.journal && !migrated).toBe(false);
        });
      },
    );

    it.each(parts(["interrupt"]))(
      "stops before the first change, or finishes (%s, part %i)",
      async (...part) => {
        await eachCall(part, (result) => {
          expectWhole(result);
          if (result.status !== 0) {
            expect(result.stderr).toContain("interrupted");
            expect(result.state.applied).toEqual([FIRST]);
            expectUntouched(result);
          }
        });
      },
    );

    it.each(parts(["kill-before", "kill-during", "kill-after"]))(
      "works when the same line runs again (%s, part %i)",
      async (...part) => {
        await eachCall(part, async (result) => {
          if (result.status === "killed") await expectFinished(result);
        });
      },
    );
  });

  describe("a backup folder that can't be used", () => {
    const half = `uat-20260101T000000000Z-before-${OLD}.dump.partial`;
    const spoil: [string, (backups: string) => void][] = [
      [
        "is a file",
        (dir) => {
          rmSync(dir, { recursive: true });
          writeFileSync(dir, "");
        },
      ],
      ["can't be read", (dir) => chmodSync(dir, 0o300)],
      [
        "can't be written and has half a backup",
        (dir) => {
          writeFileSync(join(dir, half), "");
          chmodSync(dir, 0o500);
        },
      ],
    ];
    const spoiled = (change: (backups: string) => void) => {
      const { root, backups } = mainFolder();
      change(backups);
      return { root, restore: () => chmodSync(backups, 0o700) };
    };

    it.each(spoil)("doesn't stop a way back when it %s", async (_, change) => {
      const { root, restore } = spoiled(change);
      const state = world();
      kept(state);
      try {
        const result = await runIn(root, BACK, state);
        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("! leftovers in UAT_BACKUP_DIR stay");
        expect(images(result.state)).toEqual(all(newImage));
      } finally {
        restore();
      }
    });

    it.each(spoil)("refuses a migration when it %s", async (_, change) => {
      const { root, restore } = spoiled(change);
      const state = world();
      withMigration(state);
      try {
        for (const line of ["check claude/x", MIGRATE]) {
          const { stderr, status } = await runIn(root, line, state);
          expect(stderr).toMatch(
            /UAT_BACKUP_DIR in infra\/.env (is not an existing folder|can't be read and written)/,
          );
          expect(stderr).not.toContain("Error");
          expect(status).toBe(1);
        }
      } finally {
        restore();
      }
    });
  });

  it("leaves the source of a migration that still runs", async () => {
    const { root } = mainFolder();
    const source = join(root, ".git/gctp-uat/source-aB3xYz");
    mkdirSync(source);
    const state = { ...world(), migrating: "still-runs" };
    kept(state);
    const { stderr, status } = await runIn(root, BACK, state);
    expect(stderr).toContain("a migration still runs on UAT");
    expect(status).toBe(1);
    expect(existsSync(source)).toBe(true);
  });

  it("hides settings in an error that it doesn't expect", async () => {
    const { root, backups } = mainFolder();
    symlinkSync("/nowhere", join(backups, "uat-lost.dump"));
    const state = world();
    withMigration(state);
    const result = await runIn(root, MIGRATE, state, { crash: true });
    expect(result.stderr).toMatch(/ENOENT.*<setting>\/uat-lost\.dump/);
    expect(result.stderr).toMatch(/uat\.mjs\?\d+:/);
    expect(result.stderr).not.toContain(backups);
    expect(result.status).toBe(1);
  });

  it("removes what a killed run left, and nothing else", async () => {
    const { root, backups } = mainFolder();
    const state = world();
    withMigration(state);
    const stamp = `uat-20260101T000000000Z-before-${OLD}.dump`;
    const files = {
      [`${stamp}.partial`]: false,
      [stamp]: true,
      [`uat-mine-${OLD}.dump.partial`]: true,
    };
    const folders = { "source-aB3xYz": false, "source-of-mine": true };
    for (const file of Object.keys(files))
      writeFileSync(join(backups, file), "");
    const own = join(root, ".git/gctp-uat");
    for (const folder of Object.keys(folders)) mkdirSync(join(own, folder));
    const check = await runIn(root, "check claude/x", state);
    expect(readdirSync(own)).toContain("source-aB3xYz");
    const { stdout, status } = await runIn(root, MIGRATE, check.state);
    expect(status).toBe(0);
    for (const [file, stays] of Object.entries(files)) {
      expect(readdirSync(backups).includes(file), file).toBe(stays);
    }
    expect(readdirSync(own).filter((f) => f.startsWith("source-"))).toEqual([
      "source-of-mine",
    ]);
    expect(stdout).toContain("now has 2 backup(s)");
  });

  describe("after a kill halfway", () => {
    const halfway = async (env: Options["env"] = {}) => {
      const { calls } = await uat(MIGRATE, withMigration);
      const at = calls.findIndex((call) => call.endsWith(" web")) + 1;
      return uat(MIGRATE, withMigration, { env, at, event: "kill-before" });
    };

    it("gives the line whole when a setting's value is part of it", async () => {
      const { root, state } = await halfway({ KEY: "cccc", NAME: "second" });
      const { stderr } = await runIn(root, "check claude/x", state);
      expect(stderr).toContain(`Finish it first, with:\n\npnpm uat ${MIGRATE}`);
    });

    it("doesn't repeat a line that it can't have written", async () => {
      const { root, state } = await halfway();
      const file = join(root, ".git/gctp-uat/change.json");
      const job = JSON.parse(readFileSync(file, "utf8"));
      job.line += "; other";
      writeFileSync(file, JSON.stringify(job));
      const { stderr, status } = await runIn(root, "check claude/x", state);
      expect(stderr).toContain("change.json can't be read");
      expect(stderr).not.toContain("; other");
      expect(status).toBe(1);
    });

    it("asks for the same line first", async () => {
      const { root, state } = await halfway();
      expect(images(state)[0]).toEqual([newImage.api]);
      for (const line of ["check claude/x", `back ${OLD} --replaces ${NEW}`]) {
        const { stderr, status } = await runIn(root, line, state);
        expect(stderr).toContain(
          `Finish it first, with:\n\npnpm uat ${MIGRATE}`,
        );
        expect(status).toBe(1);
      }
    });

    it("finishes also when the branch got a new commit meanwhile", async () => {
      const { root, state } = await halfway();
      state.github["refs/heads/claude/x"] = OTHER;
      const { status } = await runIn(root, MIGRATE, state);
      expect(status).toBe(0);
    });

    it("looks at UAT again when someone solved it by hand", async () => {
      const { root, state } = await halfway();
      const byHand = image("7", 7);
      state.images[byHand] = { ...state.images[oldImage.api], label: OTHER };
      state.containers.api[0].image = byHand;
      const { stderr } = await runIn(root, MIGRATE, state);
      expect(stderr).toContain(`UAT runs api=${OTHER}`);
    });
  });

  // The tests above call the script's handler. Here the script and the programs
  // it starts are real processes, and get the signal as from a terminal.
  // One run can't be split, and starts over a hundred programs.
  describe.concurrent("a real signal", { timeout: 180_000 }, () => {
    /** One run, held at a call: `act` does something then, and lets it go on. */
    async function real(
      holdAt: string,
      line: string,
      change: (w: World) => void,
      act: (run: {
        script: ChildProcess;
        signal: (name: NodeJS.Signals) => void;
        seen: (text: string) => Promise<void>;
        goOn: () => void;
      }) => Promise<void> | void,
    ) {
      const { root } = mainFolder();
      const home = `${root}-home`;
      mkdirSync(home);
      for (const name of ["docker", "git", "tar", "flock", "gh"]) {
        writeFileSync(
          join(home, name),
          `#!/bin/sh\nexec "${process.execPath}" "${join(repo, "apps/api/test/uat-stand-in.mjs")}" --as ${name} "$@"\n`,
          { mode: 0o755 },
        );
      }
      const state = { ...world(), holdAt };
      change(state);
      state.gitDir = state.commonDir = join(root, ".git");
      state.envFile = join(root, "infra/.env");
      const stateFile = join(home, "state.json");
      writeFileSync(stateFile, JSON.stringify(state));
      const script = spawn(
        process.execPath,
        ["scripts/uat.mjs", ...line.split(" ")],
        {
          cwd: root,
          detached: true, // its own process group, as in a terminal
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            PATH: home, // only stand-ins: no way to the real Docker or GitHub
            HOME: home,
            TMPDIR: top,
            UAT_RETRY_MS: "0",
          },
        },
      );
      let output = "";
      for (const stream of [script.stdout, script.stderr]) {
        stream.on("data", (data) => (output += data));
      }
      let status: unknown;
      const closed = new Promise<void>((done) =>
        script.on("close", (code, by) => {
          status = by ?? code;
          done();
        }),
      );
      const goOn = () => writeFileSync(join(home, "go"), "");
      // A sign, or the end of the script; never a fixed time.
      const until = (sign: () => boolean) =>
        vi.waitFor(() => expect(status !== undefined || sign()).toBe(true), {
          timeout: 150_000,
        });
      try {
        await until(() => existsSync(join(home, "held")));
        await act({
          script,
          signal: (name) => process.kill(-script.pid!, name),
          seen: (text) => until(() => output.includes(text)),
          goOn,
        });
        await closed;
      } finally {
        goOn(); // never leave a held program
      }
      const after = JSON.parse(readFileSync(stateFile, "utf8")) as World;
      return { status, output, state: after };
    }

    // Everywhere else a stand-in answers for land.mjs.
    it.each([
      [["build"], "\n      - the check 'build' has not finished\n", 1],
      [[], `\npnpm uat ${MIGRATE}\n`, 0],
    ])("the real land:check with %j unfinished", async (checks, text, code) => {
      const { status, output } = await real(
        "never",
        "check claude/x",
        (w) => {
          withMigration(w);
          w.prs[0].unfinished = checks;
        },
        () => {},
      );
      expect(output).toContain(text);
      expect(output.includes("PR 180 must be ready")).toBe(code === 1);
      expect(status).toBe(code);
    });

    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    it.each(signals)("%s during the switch lets it finish", async (name) => {
      const { status, output, state } = await real(
        "--force-recreate api",
        BACK,
        kept,
        async ({ signal, seen, goOn }) => {
          signal(name);
          await seen("interrupt received");
          goOn();
        },
      );
      expect(output).toContain("the interrupt came too late");
      expect(status).toBe(0);
      expect(images(state)).toEqual(all(newImage));
    });

    it("finishes when nobody reads its output any more", async () => {
      const { status, state } = await real(
        " build ",
        MIGRATE,
        withMigration,
        ({ script, goOn }) => {
          script.stdout!.destroy();
          script.stderr!.destroy();
          goOn();
        },
      );
      expect(images(state)).toEqual(all(newImage));
      expect(state.applied).toEqual([FIRST, SECOND]);
      expect(status).toBe(0);
    });

    it.each(signals)("%s during the build changes nothing", async (name) => {
      const { status, output, state } = await real(
        " build ",
        DEPLOY,
        () => {},
        ({ signal }) => signal(name),
      );
      expect(output).toContain("interrupted, UAT not changed");
      expect(status).toBe(1);
      expect(images(state)).toEqual(all(oldImage));
      expect(state.recreated).toEqual([]);
    });
  });

  // The other tests start the script itself.
  it("gets its arguments through pnpm unchanged", () => {
    const dir = mkdtempSync(join(top, "pnpm-"));
    mkdirSync(join(dir, "scripts"));
    const script = readFileSync(join(repo, "scripts/uat.mjs"), "utf8");
    const start = "  const start = command(args);\n";
    expect(script).toContain(start);
    writeFileSync(
      join(dir, "scripts/uat.mjs"),
      script.replace(start, "  console.log(JSON.stringify(args)); return 0;\n"),
    );
    cpSync(join(repo, "package.json"), join(dir, "package.json"));
    const args = ["deploy", "$(id)", "a b", "'\"\\", "--replaces"];
    const { stdout } = spawnSync("pnpm", ["--silent", "uat", ...args], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(JSON.parse(stdout)).toEqual(args);
  });
});
