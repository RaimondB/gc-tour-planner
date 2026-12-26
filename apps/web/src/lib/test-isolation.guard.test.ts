// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Tests can't break each other by changing the same data: a browser test runs
 * as an account of its own, and an integration test gets its database from the
 * shared fixture (docs/sdlc/testing.md, "Tests don't share what they change").
 *
 * Each rule looks for a name, not for a way to import it, and lists the only
 * files that may contain it.
 */

/** Files that take more than types from Playwright. The others use account.ts. */
const USE_PLAYWRIGHT_ITSELF: Record<string, string> = {
  "account.ts": "the fixture that gives each test its account",
  "account-change.spec.ts": "its accounts are made up, not on the server",
  "global-setup.ts": "runs before any test",
  "network-change.regression.spec.ts": "doesn't open the app",
  "share-needs-sign-in.spec.ts": "its accounts are made up, not on the server",
};

/** Files that name PostGIS. The others use postgres-fixture.ts. */
const NAME_POSTGIS: Record<string, string> = {
  "integration/postgres-fixture.ts": "the fixture that starts it",
  "integration/uat-script.integration.spec.ts":
    "tests a script that starts a whole stack, so it needs a compose file",
  "uat-script.spec.ts": "only text in made-up compose files; starts nothing",
};

function filesWith(root: string, uses: (text: string) => boolean): string[] {
  const dir = fileURLToPath(new URL(root, import.meta.url));
  return (readdirSync(dir, { recursive: true }) as string[])
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => /\.[cm]?[jt]sx?$/.test(f))
    .filter((f) => uses(readFileSync(dir + f, "utf8")))
    .sort();
}

describe("browser tests", () => {
  it("take everything but types from account.ts, not from Playwright", () => {
    const files = filesWith("../../e2e/", (text) =>
      /["'`]@?playwright\/test["'`]/.test(
        text.replace(/^import type \{[^}]*\} from "@playwright\/test";$/gm, ""),
      ),
    );
    expect(
      files,
      "Take `test` and `expect` from ./account.js. For a type, write " +
        '`import type { Page } from "@playwright/test"`, not `import { type Page }`.',
    ).toEqual(Object.keys(USE_PLAYWRIGHT_ITSELF).sort());
  });
});

describe("integration tests", () => {
  it("get their database from postgres-fixture.ts", () => {
    const files = filesWith("../../../api/test/", (text) =>
      /postgis\/postgis|PostgreSqlContainer/.test(text),
    );
    expect(files).toEqual(Object.keys(NAME_POSTGIS).sort());
  });
});
