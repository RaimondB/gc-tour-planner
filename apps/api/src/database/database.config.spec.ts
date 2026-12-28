// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_DB_PASSWORD } from "./database.config.js";
import { DatabaseModule } from "./database.module.js";
import { KYSELY } from "./database.tokens.js";

const REFUSED =
  "The database still has the example password. Change it in Postgres first, " +
  "then in POSTGRES_PASSWORD and DATABASE_URL in infra/.env. " +
  "See docs/sdlc/release-and-deploy.md.";
const url = (password: string) =>
  `postgresql://gctp:${password}@postgres:5432/gctp`;

/** Starts the API's database part with these settings; nothing connects. */
async function start(mode: string | undefined, databaseUrl: string) {
  vi.stubEnv("NODE_ENV", mode);
  vi.stubEnv("DATABASE_URL", databaseUrl);
  const app = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      DatabaseModule,
    ],
  }).compile();
  await app.get<Kysely<unknown>>(KYSELY).destroy();
  await app.close();
}

describe("the example database password", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("stops a production API from starting", async () => {
    await expect(start("production", url("gctp-dev"))).rejects.toThrow(
      new Error(REFUSED),
    );
    // The same password, written another way.
    await expect(start("production", url("gctp%2Ddev"))).rejects.toThrow(
      new Error(REFUSED),
    );
  });

  it("is fine outside production", async () => {
    await start(undefined, url("gctp-dev"));
    await start("uat", url("gctp-dev"));
  });

  it("doesn't stop a production API with a password of its own", async () => {
    await start("production", url("Xq7fJ2mWc9"));
    await start("production", url("gctp-dev2"));
  });

  it("is the one in infra/.env.example", () => {
    const example = readFileSync(
      fileURLToPath(new URL("../../../../infra/.env.example", import.meta.url)),
      "utf8",
    );
    expect(example).toContain(`\nPOSTGRES_PASSWORD=${EXAMPLE_DB_PASSWORD}\n`);
    expect(example).toContain(`\nDATABASE_URL=${url(EXAMPLE_DB_PASSWORD)}\n`);
  });
});

describe("DATABASE_URL", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is needed", async () => {
    await expect(start("production", "")).rejects.toThrow(
      "DATABASE_URL is not set",
    );
  });
});
