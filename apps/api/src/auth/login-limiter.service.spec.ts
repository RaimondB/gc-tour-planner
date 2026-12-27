// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Redis } from "ioredis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginLimiterService } from "./login-limiter.service.js";

const MINUTE = 60_000;

/** Counters that end after their time, as in Valkey. */
function fakeValkey(): Redis {
  const counters = new Map<string, { n: number; ends: number }>();
  const live = (key: string) => {
    const counter = counters.get(key);
    return counter && counter.ends > Date.now() ? counter : undefined;
  };
  return {
    incr: async (key: string) => {
      const counter = live(key) ?? { n: 0, ends: Infinity };
      counters.set(key, counter);
      return ++counter.n;
    },
    expire: async (key: string, seconds: number) => {
      const counter = live(key);
      if (counter) counter.ends = Date.now() + seconds * 1000;
      return counter ? 1 : 0;
    },
    del: async (key: string) => (counters.delete(key) ? 1 : 0),
  } as unknown as Redis;
}

describe("LoginLimiterService (FR-P9)", () => {
  let limiter: LoginLimiterService;

  beforeEach(() => {
    vi.useFakeTimers();
    limiter = new LoginLimiterService(fakeValkey());
  });
  afterEach(() => void vi.useRealTimers());

  async function tenAttempts(email = "anna@example.test"): Promise<void> {
    for (let i = 0; i < 10; i++) await limiter.hit("login", email);
  }
  const TOO_MANY = { status: 429 };

  it("takes ten attempts for an address, and then none until 15 minutes after the first", async () => {
    await tenAttempts();
    await expect(limiter.hit("login", "anna@example.test")).rejects.toThrow(
      "Too many attempts",
    );
    vi.advanceTimersByTime(14 * MINUTE);
    // Trying on doesn't get anyone in, however the address is written.
    await expect(
      limiter.hit("login", " Anna@Example.test "),
    ).rejects.toMatchObject(TOO_MANY);
    vi.advanceTimersByTime(MINUTE);
    await limiter.hit("login", "anna@example.test");
  });

  it("counts each address and each kind of attempt on its own", async () => {
    await tenAttempts();
    await limiter.hit("login", "ben@example.test");
    await limiter.hit("password", "anna@example.test");
    await limiter.reset("login", "ben@example.test");
    await limiter.reset("password", "anna@example.test");
    await expect(
      limiter.hit("login", "anna@example.test"),
    ).rejects.toMatchObject(TOO_MANY);
  });

  it("starts again after a sign-in that worked", async () => {
    await tenAttempts();
    await limiter.reset("login", "Anna@example.test");
    await tenAttempts();
  });
});
