// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ConfigService } from "@nestjs/config";
import { describe, expect, it } from "vitest";
import { loadAuthConfig } from "./auth.config.js";

const load = (env: Record<string, string>) =>
  loadAuthConfig({ get: (key: string) => env[key] } as ConfigService);

describe("the dev bypass", () => {
  it("stops a production API from starting", () => {
    const production = { NODE_ENV: "production", AUTH_SESSION_SECRET: "x" };
    expect(() => load({ ...production, AUTH_DEV_BYPASS: "1" })).toThrow(
      /AUTH_DEV_BYPASS must not be enabled in production/,
    );
    expect(load(production).devBypass).toBe(false);
  });

  it("is off unless it is asked for", () => {
    expect(load({}).devBypass).toBe(false);
    expect(load({ AUTH_DEV_BYPASS: "0" }).devBypass).toBe(false);
    expect(load({ AUTH_DEV_BYPASS: "1" }).devBypass).toBe(true);
  });
});
