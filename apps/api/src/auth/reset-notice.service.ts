// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import { Redis } from "ioredis";
import { VALKEY } from "./valkey.tokens.js";

const TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * Remembers that a user is still to be told that the first Google sign-in reset
 * the earlier sign-in methods (FR-P5b): when that sign-in fails after the reset,
 * the next one tells.
 */
@Injectable()
export class ResetNoticeService {
  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  private key(userId: string): string {
    return `reset-notice:${userId}`;
  }

  async remember(userId: string): Promise<void> {
    await this.valkey.set(this.key(userId), "1", "EX", TTL_SECONDS);
  }

  /** Whether the user is still to be told; asking counts as telling. */
  async take(userId: string): Promise<boolean> {
    return (await this.valkey.del(this.key(userId))) === 1;
  }

  /** For a deleted account. */
  async forget(userId: string): Promise<void> {
    await this.valkey.del(this.key(userId));
  }
}
