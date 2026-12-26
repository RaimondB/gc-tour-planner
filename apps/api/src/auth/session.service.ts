// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { Privacy } from "@gctp/shared";
import { Redis } from "ioredis";
import { VALKEY } from "./valkey.tokens.js";

/** The value stored in Valkey under a session id. */
export interface SessionData {
  /** User id (the `sub`). */
  sub: string;
  email: string;
  displayName: string;
  /** Admin role (FR-P12), captured at session establishment. */
  isAdmin: boolean;
  /** Double-submit CSRF token, minted with the session. */
  csrf: string;
  /** Issued-at, epoch seconds. */
  iat: number;
}

const SESSION_PREFIX = "sess:";
const DAY_SECONDS = 24 * 60 * 60;

/**
 * Valkey-backed server sessions (ADR-0021). A session is an opaque random id
 * (the cookie value); its claims live in Valkey under `sess:<id>` with a
 * sliding TTL, up to a maximum since the sign-in. This makes logout/revocation
 * instant (delete the key) and "log out everywhere" trivial (delete all of a
 * user's keys) — neither is possible with a stateless JWT.
 */
@Injectable()
export class SessionService {
  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  /** Opaque, URL-safe 256-bit token. */
  private newToken(): string {
    return randomBytes(32).toString("base64url");
  }

  private key(sessionId: string): string {
    return SESSION_PREFIX + sessionId;
  }

  /** From now: the time without use, or less when the maximum comes first. */
  private secondsLeft(iat: number): number {
    const age = Math.floor(Date.now() / 1000) - iat;
    return Math.min(
      Privacy.SESSION_IDLE_DAYS * DAY_SECONDS,
      Privacy.SESSION_MAX_DAYS * DAY_SECONDS - age,
    );
  }

  /**
   * Create a session for a user. Returns the session id (the cookie value) and
   * the CSRF token bound to it.
   */
  async create(user: {
    id: string;
    email: string;
    displayName: string;
    isAdmin: boolean;
  }): Promise<{ sessionId: string; csrf: string }> {
    const sessionId = this.newToken();
    const csrf = this.newToken();
    const data: SessionData = {
      sub: user.id,
      email: user.email,
      displayName: user.displayName,
      isAdmin: user.isAdmin,
      csrf,
      iat: Math.floor(Date.now() / 1000),
    };
    await this.valkey.set(
      this.key(sessionId),
      JSON.stringify(data),
      "EX",
      this.secondsLeft(data.iat),
    );
    return { sessionId, csrf };
  }

  /**
   * Look up a session and renew it (FR-P7): every authenticated request extends
   * it. Returns null for a missing/expired/corrupt session, and for one that
   * reached the maximum, which ends here.
   */
  async get(sessionId: string): Promise<SessionData | null> {
    const raw = await this.valkey.get(this.key(sessionId));
    if (!raw) return null;
    let data: SessionData;
    try {
      data = JSON.parse(raw) as SessionData;
    } catch {
      return null;
    }
    const secondsLeft = this.secondsLeft(data.iat);
    // Also without a usable `iat`.
    if (!(secondsLeft > 0)) {
      await this.destroy(sessionId);
      return null;
    }
    // Only EXPIRE, never a write: it can't bring back a session that a sign-out
    // deleted meanwhile, and says so.
    const renewed = await this.valkey.expire(this.key(sessionId), secondsLeft);
    return renewed === 1 ? data : null;
  }

  /** Whether a session still exists; unlike {@link get} it extends nothing. */
  async exists(sessionId: string): Promise<boolean> {
    return (await this.valkey.exists(this.key(sessionId))) === 1;
  }

  /** Delete a session (logout / instant revocation, FR-P6). */
  async destroy(sessionId: string): Promise<void> {
    await this.valkey.del(this.key(sessionId));
  }

  /**
   * Delete every session of a user ("log out everywhere"; account deletion,
   * FR-P15; the first Google sign-in, FR-P5b). Sessions are keyed by id, so
   * this scans `sess:*` — a handful of keys per user on a small deployment;
   * fine for a rare, user-initiated act. Returns how many were deleted.
   */
  async destroyAllForUser(userId: string): Promise<number> {
    let cursor = "0";
    let deleted = 0;
    do {
      const [next, keys] = await this.valkey.scan(
        cursor,
        "MATCH",
        `${SESSION_PREFIX}*`,
        "COUNT",
        200,
      );
      cursor = next;
      if (keys.length === 0) continue;
      const values = await this.valkey.mget(...keys);
      const mine = keys.filter((_, i) => {
        const raw = values[i];
        if (!raw) return false;
        try {
          return (JSON.parse(raw) as SessionData).sub === userId;
        } catch {
          return false;
        }
      });
      if (mine.length > 0) deleted += await this.valkey.del(...mine);
    } while (cursor !== "0");
    return deleted;
  }
}
