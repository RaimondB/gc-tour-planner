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
 */

/** Browser specs that take Playwright's own `test`. Say why. */
const WITHOUT_OWN_ACCOUNT: Record<string, string> = {
  "account-change.spec.ts": "its accounts are made up, not on the server",
  "google-linked-notice.spec.ts":
    "only its admin tools test: that needs the dev user, who is an admin",
  "landing-region-request.spec.ts":
    "signed-out visitors; the one spec that writes a region request, which belongs to no account",
  "network-change.regression.spec.ts": "doesn't open the app",
};

function code(root: string): { file: string; text: string }[] {
  const dir = fileURLToPath(new URL(root, import.meta.url));
  return (readdirSync(dir, { recursive: true }) as string[])
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => f.endsWith(".ts"))
    .map((file) => ({
      file,
      text: readFileSync(dir + file, "utf8").replace(
        /\/\*[\s\S]*?\*\/|(^|\s)\/\/.*/g,
        "",
      ),
    }));
}

/** The modules a file imports `test` from, also under another name. */
function testComesFrom(text: string): string[] {
  return [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)]
    .filter(([, names]) =>
      names!.split(",").some((n) => /^test(\s+as\s+\w+)?$/.test(n.trim())),
    )
    .map(([, , module]) => module!);
}

describe("browser tests", () => {
  const specs = code("../../e2e/").filter(({ file }) =>
    file.endsWith(".spec.ts"),
  );

  it("are found", () => {
    expect(specs.length).toBeGreaterThan(20);
  });

  it("take `test` from account.ts", () => {
    const others = specs
      .filter(({ text }) => testComesFrom(text).join() !== "./account.js")
      .map(({ file }) => file);
    expect(others.sort()).toEqual(Object.keys(WITHOUT_OWN_ACCOUNT).sort());
  });
});

describe("integration tests", () => {
  it("get their database from postgres-fixture.ts", () => {
    const starting = code("../../../api/test/")
      .filter(({ text }) => text.includes("PostgreSqlContainer"))
      .map(({ file }) => file);
    expect(starting).toEqual(["integration/postgres-fixture.ts"]);
  });
});
