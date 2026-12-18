// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import type { Redis } from "ioredis";
import { VALKEY } from "../auth/valkey.tokens.js";

/** At most one walk sync from a user's devices per this long (FR-D3). */
export const DEVICE_SYNC_COOLDOWN_MS = 60_000;

/** DI token for {@link SyncCooldown}. */
export const DEVICE_SYNC_COOLDOWN = Symbol.for(
  "@gctp/api/garmin/DEVICE_SYNC_COOLDOWN",
);

export interface SyncCooldown {
  /** True when the user may sync now (and starts the cooldown); false within it. */
  take(userId: string): Promise<boolean>;
}

/**
 * Valkey-backed: `SET … NX PX`, so every replica and every device of the user
 * shares one window. Each device sync asks Garmin with the user's key; the
 * cooldown keeps several devices, a loop or a leaked token from hammering it.
 */
@Injectable()
export class ValkeySyncCooldown implements SyncCooldown {
  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  async take(userId: string): Promise<boolean> {
    const ok = await this.valkey.set(
      `garmin:device-sync:${userId}`,
      "1",
      "PX",
      DEVICE_SYNC_COOLDOWN_MS,
      "NX",
    );
    return ok === "OK";
  }
}

export const deviceSyncCooldownProvider = {
  provide: DEVICE_SYNC_COOLDOWN,
  useClass: ValkeySyncCooldown,
};
