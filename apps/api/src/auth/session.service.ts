// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { Redis } from "ioredis";
import type { AuthConfig } from "./auth.config.js";
import { AUTH_CONFIG } from "./auth.config.js";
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

/** A session in use, and how long it and its cookies last from now. */
export type LiveSession = SessionData & { secondsLeft: number };

const SESSION_PREFIX = "sess:";

/** A session ends this long after the sign-in, also when it is used: never
 * more than 6 months. */
const SESSION_MAX_SECONDS = 180 * 24 * 60 * 60;

/**
 * Valkey-backed server sessions (ADR-0021). A session is an opaque random id
 * (the cookie value); its claims live in Valkey under `sess:<id>` with a
 * sliding TTL, up to a maximum since the sign-in. This makes logout/revocation
 * instant (delete the key) and "log out everywhere" trivial (delete all of a
 * user's keys) — neither is possible with a stateless JWT.
 */
@Injectable()
export class SessionService {
  constructor(
    @Inject(VALKEY) private readonly valkey: Redis,
    @Inject(AUTH_CONFIG) private readonly cfg: AuthConfig,
  ) {}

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
    return Math.min(this.cfg.sessionTtlSeconds, SESSION_MAX_SECONDS - age);
  }

  /**
   * Create a session for a user. Returns the session id (the cookie value), the
   * CSRF token bound to it and how long both last.
   */
  async create(user: {
    id: string;
    email: string;
    displayName: string;
    isAdmin: boolean;
  }): Promise<{ sessionId: string; csrf: string; secondsLeft: number }> {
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
    const secondsLeft = this.secondsLeft(data.iat);
    await this.valkey.set(
      this.key(sessionId),
      JSON.stringify(data),
      "EX",
      secondsLeft,
    );
    return { sessionId, csrf, secondsLeft };
  }

  /**
   * Look up a session and renew it (FR-P7): every authenticated request extends
   * it. Returns null for a missing/expired/corrupt session, and for one that
   * reached the maximum, which ends here.
   */
  async get(sessionId: string): Promise<LiveSession | null> {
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
    return renewed === 1 ? { ...data, secondsLeft } : null;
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
