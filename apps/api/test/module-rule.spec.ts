// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// The module rule (ADR-0060) is only worth something when the check finds what
// breaks it. Each test writes a small made-up repo and reads the messages. The
// real code is checked by a test in each package.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PACKAGES,
  describeReach,
  moduleProblems,
} from "@gctp/config/module-rule";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const repo = fileURLToPath(new URL("../../..", import.meta.url));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gctp-module-rule-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

/** The messages for a web package with these files in `src`. */
function web(files: Record<string, string>): string[] {
  write({ "apps/web/src/lib/api.ts": "export const api = 1;" });
  for (const [file, text] of Object.entries(files))
    write({ [`apps/web/src/${file}`]: text });
  return moduleProblems(ts, PACKAGES.web, root);
}

describe("the module check finds", () => {
  it("nothing in modules that follow the rule", () => {
    expect(
      web({
        "main.tsx": 'import "./styles.css";\nimport { App } from "./App.js";',
        "styles.css": "",
        "App.tsx": 'export { map as App } from "./features/map/map.js";',
        "features/map/map.tsx":
          'import { tour } from "../tours/deep/tour.js";\nexport const map = tour;',
        "features/tours/deep/tour.ts":
          'import { api } from "../../../lib/api.js";\nimport { near } from "../near.js";\nexport const tour = api + near;',
        "features/tours/near.ts":
          'import type { X } from "some-package";\nexport const near = 1;',
      }),
    ).toEqual([]);
  });

  it("a circle, with the two files that close it", () => {
    const [problem, ...others] = web({
      "features/map/MapView.tsx":
        '\nimport { tour } from "../tours/tour.js";\nexport const map = tour;',
      "features/tours/tour.ts": "export const tour = 1;",
      "features/tours/list.ts": 'import { map } from "../map/MapView.js";',
    });
    expect(others).toEqual([]);
    expect(problem).toContain("features/map → features/tours → features/map");
    expect(problem).toContain(
      "apps/web/src/features/map/MapView.tsx:2 imports features/tours/tour.ts",
    );
    expect(problem).toContain(
      "apps/web/src/features/tours/list.ts:1 imports features/map/MapView.tsx",
    );
    expect(problem).toMatch(/Remove one of these imports.*base module \(lib\)/);
  });

  it("a circle through a third module, and names all that are tied to it", () => {
    const problems = web({
      "features/a/a.ts": 'import "../b/b.js";',
      "features/b/b.ts": 'import "../c/c.js";',
      "features/c/c.ts": 'import "../a/a.js";\nimport "../d/d.js";',
      "features/d/d.ts": 'import "../c/c.js";',
      "features/e/e.ts": 'import "../a/a.js";',
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("features/c → features/d → features/c");
    expect(problems[0]).toContain(
      "circles: features/a, features/b, features/c, features/d\n",
    );
  });

  it("two circles that have nothing to do with each other", () => {
    expect(
      web({
        "features/a/a.ts": 'import "../b/b.js";',
        "features/b/b.ts": 'import "../a/a.js";',
        "features/c/c.ts": 'import "../d/d.js";',
        "features/d/d.ts": 'import "../c/c.js";',
      }),
    ).toHaveLength(2);
  });

  it.each([
    ["import type", 'import type { Map } from "../map/map.js";'],
    ["import { type }", 'import { type Map } from "../map/map.js";'],
    ["export type", 'export type { Map } from "../map/map.js";'],
    ["export *", 'export * from "../map/map.js";'],
    ["an import type in a type", 'type M = import("../map/map.js").Map;'],
    ["import() at runtime", 'const m = () => import("../map/map.js");'],
    ["import() in backticks", "const m = () => import(`../map/map.js`);"],
    ["import = require", 'import m = require("../map/map.js");'],
    ["several lines", 'import {\n  type Map,\n} from\n  "../map/map.js";'],
    ["no extension", 'import "../map/map";'],
    ["the index of a folder", 'import "../map";'],
  ])("a circle made with %s", (_, back) => {
    const problems = web({
      "features/map/map.ts":
        'import { tour } from "../tours/tour.js";\nexport type Map = 1;',
      "features/map/index.ts": "",
      "features/tours/tour.ts": `${back}\nexport const tour = 1;`,
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("in a circle");
  });

  it("a base module that imports a feature, also for only a type", () => {
    const problems = web({
      "features/walk/walk.ts": "export type Walk = 1;",
      "lib/store.ts": 'import type { Walk } from "../features/walk/walk.js";',
    });
    expect(problems).toEqual([
      expect.stringMatching(
        /^apps\/web\/src\/lib\/store\.ts:1 imports features\/walk\/walk\.ts\. lib is a base module/,
      ),
    ]);
  });

  it("only that import, not also the circles it makes with features that use the base", () => {
    const files = {
      "features/map/map.ts": 'import "../../lib/api.js";',
      "features/walk/walk.ts": 'import "../map/map.js";',
      "lib/store.ts": 'import "../features/walk/walk.js";',
    };
    const reported = expect.stringContaining("lib is a base module");
    expect(web(files)).toEqual([reported]);

    // A circle between the features themselves is another mistake.
    const back = { "features/map/back.ts": 'import "../walk/walk.js";' };
    const [base, circle, ...others] = web({ ...files, ...back });
    expect(base).toEqual(reported);
    expect(circle).toContain("features/map → features/walk → features/map");
    expect(circle).not.toContain("Tied together");
    expect(others).toEqual([]);
  });

  it("a circle between base modules", () => {
    write({
      "apps/api/src/config/c.ts": 'import "../database/d.js";',
      "apps/api/src/database/d.ts": 'import "../config/c.js";',
      "apps/api/src/queues/q.ts": "",
    });
    expect(moduleProblems(ts, PACKAGES.api, root)).toEqual([
      expect.stringMatching(
        /config → database → config[^]*give a service that/,
      ),
    ]);
  });

  it("a circle in the shared package, with advice that fits it", () => {
    write({
      "packages/shared/src/geo/g.ts": 'import "../tours/t.js";',
      "packages/shared/src/tours/t.ts": 'import "../geo/g.js";',
    });
    expect(moduleProblems(ts, PACKAGES.shared, root)).toEqual([
      expect.stringMatching(
        /move what both sides need to a module that both import, or give code that combines/,
      ),
    ]);
  });

  it("a base module of the API that imports a feature, but not another base module", () => {
    write({
      "apps/api/src/config/c.ts": "",
      "apps/api/src/database/d.ts": 'import "../config/c.js";',
      "apps/api/src/queues/q.ts": 'import "../jobs/j.js";',
      "apps/api/src/jobs/j.ts": "",
      "apps/api/test/x.spec.ts": "",
    });
    expect(moduleProblems(ts, PACKAGES.api, root)).toEqual([
      expect.stringContaining("queues is a base module"),
    ]);
  });

  it("the shared package that imports an app, or itself by name", () => {
    write({
      "packages/shared/src/geo/index.ts":
        'import "@gctp/web";\nimport { Tours } from "@gctp/shared";',
    });
    expect(moduleProblems(ts, PACKAGES.shared, root)).toEqual([
      expect.stringMatching(/Nothing imports an app.*move .* packages\/shared/),
      expect.stringContaining("imports its own package by name"),
    ]);
  });

  it("a module that imports a file from the top", () => {
    const problems = web({
      "App.tsx": "export const App = 1;",
      "features/map/map.ts": 'import { App } from "../../App.js";',
    });
    expect(problems).toEqual([expect.stringContaining("are the top")]);
  });

  it.each([
    ["a file that doesn't exist", '"./gone.js"', "can't find"],
    ["a stylesheet that doesn't exist", '"./gone.css"', "can't find"],
    ["a file outside src", '"../../../outside.js"', "outside apps/web/src"],
    ["a file that isn't checked", '"./map.test.js"', "could miss a circle"],
  ])("an import of %s", (_, path, message) => {
    write({ "apps/web/outside.ts": "" });
    const problems = web({
      "features/map/map.ts": `import ${path};`,
      "features/map/map.test.ts": "",
    });
    expect(problems).toEqual([expect.stringContaining(message)]);
    expect(problems[0]).toContain("features/map/map.ts:1");
  });

  it("an import() whose path is made at runtime", () => {
    expect(
      web({ "features/map/map.ts": "const m = (x) => import(x);" }),
    ).toEqual([expect.stringContaining("Write the path out")]);
  });

  it("a folder without files, or without one of the base modules", () => {
    mkdirSync(join(root, "apps/web/src"), { recursive: true });
    expect(moduleProblems(ts, PACKAGES.web, root)).toEqual([
      expect.stringContaining("No source files in apps/web/src"),
    ]);
    write({ "apps/web/src/lib/api.test.ts": "", "apps/web/src/App.tsx": "" });
    expect(moduleProblems(ts, PACKAGES.web, root)).toEqual([
      expect.stringContaining("apps/web/src/lib has no source files"),
    ]);
  });

  it("no circle in tests, bench folders and the API's scripts", () => {
    write({
      "apps/api/src/config/c.ts": "",
      "apps/api/src/database/d.ts": "",
      "apps/api/src/queues/q.ts": "",
      "apps/api/src/a/a.ts": 'import "../b/b.js";',
      "apps/api/src/b/b.ts": "",
      "apps/api/src/b/b.spec.ts": 'import "../a/a.js";',
      "apps/api/src/b/bench/run.ts": 'import "../../a/a.js";',
      "apps/api/src/scripts/s.ts": 'import "../a/a.js";',
    });
    expect(moduleProblems(ts, PACKAGES.api, root)).toEqual([]);
  });
});

describe("a mock of a file that doesn't exist is found", () => {
  it.each([
    ["on one line", 'vi.mock("./gone.js", () => ({}));'],
    ["over several lines", 'vi.mock(\n  "./gone.js",\n  () => ({}),\n);'],
    ["with doMock", 'vi.doMock("./gone.js");'],
    ["with import()", 'vi.mock(import("./gone.js"));'],
    ["with a type", 'vi.mock<typeof import("./map.js")>("./gone.js");'],
    ["with importActual", 'await vi.importActual("./gone.js");'],
    ["with importActual and a type", 'vi.importActual<object>("./gone.js");'],
  ])("%s", (_, mock) => {
    const problems = web({ "features/map/map.test.tsx": `\n${mock}` });
    expect(problems).toEqual([
      expect.stringMatching(
        /^apps\/web\/src\/features\/map\/map\.test\.tsx:2 mocks or loads "\.\/gone\.js"/,
      ),
    ]);
  });

  it("also in the tests outside src", () => {
    write({
      "apps/api/src/config/c.ts": "",
      "apps/api/src/database/d.ts": "",
      "apps/api/src/queues/q.ts": "",
      "apps/api/test/integration/x.spec.ts": 'vi.mock("../../src/gone.js");',
    });
    expect(moduleProblems(ts, PACKAGES.api, root)).toEqual([
      expect.stringContaining("apps/api/test/integration/x.spec.ts:1"),
    ]);
  });

  it("but not one that exists, or one of a package", () => {
    expect(
      web({
        "features/map/map.tsx": "",
        "features/map/map.test.tsx":
          'vi.mock("./map.js");\nvi.mock("../../lib/api.js");\nvi.mock("maplibre-gl");',
      }),
    ).toEqual([]);
  });
});

describe("what a change can reach", () => {
  beforeEach(() => {
    write({
      "packages/shared/src/index.ts":
        'export * as Tours from "./tours/index.js";\nexport * as Geo from "./geo/index.js";',
      "packages/shared/src/geo/index.ts": "",
      "packages/shared/src/tours/index.ts": 'import "../geo/index.js";',
      "apps/web/src/App.tsx": 'import "./features/map/map.js";',
      "apps/web/src/lib/api.ts": 'import type { X } from "@gctp/shared/tours";',
      "apps/web/src/features/map/map.ts": 'import "../tours/deep/tour.js";',
      "apps/web/src/features/tours/deep/tour.ts":
        'import "../../../lib/api.js";',
      "apps/web/src/features/other/other.ts":
        'import { Geo } from "@gctp/shared";',
      "apps/api/src/queues/q.ts": "",
      "apps/api/src/tours/tours.ts": 'import { Tours } from "@gctp/shared";',
      "apps/api/src/walks/walks.ts": 'import "../tours/tours.js";',
    });
  });
  const reach = (folder: string) => describeReach(ts, folder, root);

  it("in web: the modules that use it, directly or through others, and the top", () => {
    const { text } = reach("apps/web/src/lib");
    expect(text).toContain("directly: features/tours\n");
    expect(text).toContain("through those: features/map\n");
    expect(text).toContain("top files: App.tsx");
  });

  it("for a deeper folder: the module above it", () => {
    const { text } = reach("apps/web/src/features/tours/deep/");
    expect(text).toContain("apps/web/src/features/tours can reach:");
    expect(text).toContain("directly: features/map\n");
  });

  it("in the API", () => {
    expect(reach("apps/api/src/tours").text).toContain("directly: walks\n");
    expect(reach("apps/api/src/queues").text).toContain("directly: nothing\n");
  });

  it("in shared: also the modules of web and the API", () => {
    const tours = reach("packages/shared/src/tours").text;
    expect(tours).toMatch(/directly: nothing\n/);
    expect(tours).toMatch(
      /apps\/web\/src:\n {2}directly: lib\n.*\n {2}top files: App\.tsx\n/,
    );
    expect(tours).toMatch(/apps\/api\/src:\n {2}directly: tours\n.*: walks\n/);
    expect(tours).not.toContain("features/other");
    const geo = reach("packages/shared/src/geo").text;
    expect(geo).toMatch(/directly: tours\n/);
    expect(geo).toMatch(/apps\/web\/src:\n {2}directly: features\/other, lib/);
  });

  it.each([
    ["outside the packages", "docs", "is not in web, API or shared"],
    ["that doesn't exist", "apps/web/src/features/gone", "features/map"],
    ["that doesn't exist in a module", "apps/web/src/lib/gone", "not a module"],
    ["with several modules", "apps/web/src/features", "features/map"],
  ])("says so for a folder %s", (_, folder, message) => {
    const { text, error } = reach(folder);
    expect(text).toBeUndefined();
    expect(error).toContain(message);
  });

  it("as the command `pnpm modules`", () => {
    const run = (...args: string[]) =>
      spawnSync("node", ["scripts/modules.mjs", ...args], {
        cwd: repo,
        encoding: "utf8",
      });
    const known = run("apps/api/src/queues");
    expect(known.status).toBe(0);
    expect(known.stdout).toMatch(/directly: .*\bjobs\b/);
    const unknown = run("apps/api/src/gone");
    expect(unknown.status).toBe(64);
    expect(unknown.stderr).toContain("apps/api/src/gone is not a module");
    expect(run().stderr).toContain("Usage: pnpm modules <folder>");
  });
});
