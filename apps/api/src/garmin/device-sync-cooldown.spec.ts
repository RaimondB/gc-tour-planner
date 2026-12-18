// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Redis } from "ioredis";
import { describe, expect, it } from "vitest";
import {
  DEVICE_SYNC_COOLDOWN_MS,
  ValkeySyncCooldown,
} from "./device-sync-cooldown.js";

describe("device walk-sync cooldown (FR-D3)", () => {
  it("takes the window with SET NX PX, per user, and refuses inside it", async () => {
    const calls: unknown[][] = [];
    const held = new Set<string>();
    const valkey = {
      set: async (...args: unknown[]) => {
        calls.push(args);
        const key = args[0] as string;
        if (held.has(key)) return null;
        held.add(key);
        return "OK";
      },
    } as unknown as Redis;
    const cooldown = new ValkeySyncCooldown(valkey);

    expect(await cooldown.take("u1")).toBe(true);
    expect(await cooldown.take("u1")).toBe(false);
    expect(await cooldown.take("u2")).toBe(true);
    expect(calls[0]).toEqual([
      "garmin:device-sync:u1",
      "1",
      "PX",
      DEVICE_SYNC_COOLDOWN_MS,
      "NX",
    ]);
  });
});
