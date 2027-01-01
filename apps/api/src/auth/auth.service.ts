// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { Auth } from "@gctp/shared";
import { AccountResetRegistry } from "./account-reset.registry.js";
import type { AuthUser } from "./auth.types.js";
import type { GoogleProfile } from "./google-oauth.service.js";
import { LoginLimiterService } from "./login-limiter.service.js";
import { PasswordService } from "./password.service.js";
import { ResetNoticeService } from "./reset-notice.service.js";
import { SessionService } from "./session.service.js";
import { UsersRepository, type UserRow } from "./users.repository.js";

/** A freshly established session, returned to the controller to set cookies. */
export interface EstablishedSession {
  user: AuthUser;
  sessionId: string;
  csrf: string;
}

/**
 * A Google sign-in, and whether the user is still to be told that the earlier
 * sign-in methods were reset (FR-P5b).
 */
export interface GoogleSession extends EstablishedSession {
  tellReset: boolean;
}

/** Rounds of the reset before the sign-in is refused (FR-P5b). */
const MAX_RESET_ROUNDS = 3;

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersRepository,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly limiter: LoginLimiterService,
    private readonly resets: AccountResetRegistry,
    private readonly notices: ResetNoticeService,
  ) {}

  private toAuthUser(row: UserRow): AuthUser {
    return {
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      isAdmin: row.isAdmin,
    };
  }

  /**
   * A session for `row`'s account; every sign-in gets its session here. Null,
   * and no session, unless the account exists and is `asProven`.
   */
  private async establish(
    row: UserRow,
    asProven: (now: UserRow) => boolean,
  ): Promise<EstablishedSession | null> {
    const user = this.toAuthUser(row);
    const { sessionId, csrf } = await this.sessions.create(user);
    let now: UserRow | undefined;
    try {
      now = await this.users.findById(row.id);
    } catch (err) {
      // The first error is the one to report, also when this fails too.
      await this.sessions.destroy(sessionId).catch(() => undefined);
      throw err;
    }
    if (now && asProven(now)) return { user, sessionId, csrf };
    await this.sessions.destroy(sessionId);
    return null;
  }

  /** For someone who proved `row`'s password: it must still be the password. */
  private establishByPassword(
    row: UserRow,
  ): Promise<EstablishedSession | null> {
    return this.establish(row, (now) => now.passwordHash === row.passwordHash);
  }

  /** For someone who proved `row`'s address with Google, whatever the password. */
  private establishByGoogle(row: UserRow): Promise<EstablishedSession | null> {
    return this.establish(row, () => true);
  }

  /** Self-service registration (FR-P5). Duplicate email → 409. */
  async register(input: Auth.RegisterInput): Promise<EstablishedSession> {
    await this.limiter.hit("register", input.email);
    const passwordHash = await this.passwords.hash(input.password);
    const row = await this.users.create({
      email: input.email,
      displayName: input.displayName,
      passwordHash,
    });
    const established = row && (await this.establishByPassword(row));
    if (!established) {
      throw new ConflictException("Email already registered");
    }
    return established;
  }

  /**
   * Password login. Generic "Invalid credentials" on every failure path, and a
   * dummy hash on the user-missing path so response timing doesn't reveal
   * whether the email exists (FR-P9 — no enumeration).
   */
  async login(input: Auth.LoginInput): Promise<EstablishedSession> {
    await this.limiter.hit("login", input.email);
    const row = await this.users.findByEmail(input.email);

    if (!row || !row.passwordHash) {
      // Equalise timing with the verify path even when there's nothing to verify.
      await this.passwords.hash(input.password);
      throw new UnauthorizedException("Invalid credentials");
    }

    const ok = await this.passwords.verify(row.passwordHash, input.password);
    if (!ok) throw new UnauthorizedException("Invalid credentials");

    const established = await this.establishByPassword(row);
    if (!established) throw new UnauthorizedException("Invalid credentials");
    await this.limiter.reset("login", input.email);
    return established;
  }

  async logout(sessionId: string | undefined): Promise<void> {
    if (sessionId) await this.sessions.destroy(sessionId);
  }

  /**
   * Set or change the signed-in user's password (FR-P5a). The request is
   * already session-authenticated; as defence-in-depth, when the account
   * **already has** a password the current one must be supplied and verified
   * (per-email rate-limited to blunt a hijacked-session brute force). An
   * OAuth-only account (`password_hash IS NULL`, e.g. a Google sign-up) sets
   * its first password without one — enabling a shareable family login.
   *
   * 409 when the account's sign-in changed since the request started: the
   * password, or a first Google sign-in (FR-P5b). `sessionId` is the request's
   * session; the dev bypass has none.
   */
  async setPassword(
    userId: string,
    input: Auth.SetPasswordInput,
    sessionId: string | undefined,
  ): Promise<void> {
    const row = await this.users.findById(userId);
    if (!row) throw new UnauthorizedException("No authenticated user");

    if (row.passwordHash) {
      await this.limiter.hit("password", row.email);
      if (!input.currentPassword) {
        throw new BadRequestException("Current password is required");
      }
      const ok = await this.passwords.verify(
        row.passwordHash,
        input.currentPassword,
      );
      if (!ok) throw new UnauthorizedException("Current password is incorrect");
      await this.limiter.reset("password", row.email);
    }

    const newHash = await this.passwords.hash(input.newPassword);
    // The session check covers an account read after the reset was complete,
    // the conditional write one read before that.
    const signedIn = !sessionId || (await this.sessions.exists(sessionId));
    if (!signedIn || !(await this.users.replacePasswordHash(row, newHash))) {
      throw new ConflictException("The account's sign-in changed meanwhile");
    }
  }

  /** The signed-in user's editable profile settings (FR-I19). */
  async getProfile(userId: string): Promise<Auth.ProfileResponse> {
    const row = await this.users.findById(userId);
    if (!row) throw new UnauthorizedException("No authenticated user");
    return { gcUserGuid: row.gcUserGuid, foundSource: row.foundSource };
  }

  /**
   * Update the signed-in user's profile: the public Geocaching account GUID
   * used for Adventure Lab completion (FR-I19) and which finds count as found
   * (ADR-0057). Omitted fields stay as they are; the GUID is already
   * trimmed/normalised by the zod schema (empty → null).
   */
  async updateProfile(
    userId: string,
    input: Auth.UpdateProfileInput,
  ): Promise<Auth.ProfileResponse> {
    const row = await this.users.findById(userId);
    if (!row) throw new UnauthorizedException("No authenticated user");
    if (input.gcUserGuid !== undefined)
      await this.users.setGcUserGuid(userId, input.gcUserGuid);
    if (input.foundSource !== undefined)
      await this.users.setFoundSource(userId, input.foundSource);
    return {
      gcUserGuid:
        input.gcUserGuid !== undefined ? input.gcUserGuid : row.gcUserGuid,
      foundSource: input.foundSource ?? row.foundSource,
    };
  }

  /**
   * Establish a session from a verified Google profile (ADR-0021 §5). Links to
   * an existing account by **verified** email, else creates an OAuth-only user
   * (`password_hash IS NULL`). An unverified Google email is refused — it must
   * never silently link to or create an account. The first Google sign-in to an
   * account whose address wasn't confirmed resets its earlier sign-in methods.
   */
  async oauthLogin(profile: GoogleProfile): Promise<GoogleSession> {
    if (!profile.emailVerified) {
      throw new UnauthorizedException("Google email is not verified");
    }

    const row =
      (await this.users.findByEmail(profile.email)) ??
      (await this.createFromGoogle(profile));
    if (!row) throw new UnauthorizedException("Could not establish account");
    if (!row.emailConfirmed) await this.resetSignInMethods(row.id);
    const established = await this.establishByGoogle(row);
    if (!established) {
      throw new UnauthorizedException("Could not establish account");
    }
    // Only now: an earlier attempt may have reset and then failed to sign in.
    return { ...established, tellReset: await this.notices.take(row.id) };
  }

  private async createFromGoogle(
    profile: GoogleProfile,
  ): Promise<UserRow | undefined> {
    const displayName =
      profile.name?.trim() || profile.email.split("@")[0] || profile.email;
    const created = await this.users.create({
      email: profile.email,
      displayName,
      passwordHash: null,
      emailConfirmed: true,
    });
    // On a create race (concurrent first sign-in), fall back to the now-present row.
    return created ?? (await this.users.findByEmail(profile.email));
  }

  /**
   * Remove the password, end the sessions and disconnect the devices of an
   * account whose address Google confirms for the first time (FR-P5b, ADR-0021
   * §5). The order matters, because other requests may run at the same moment:
   * without the password no new session starts, without a session no device is
   * approved, and the address counts as confirmed only once all that is done and
   * the message to the user is remembered. A failure on the way leaves it
   * unconfirmed, so the next sign-in starts again.
   */
  private async resetSignInMethods(userId: string): Promise<void> {
    for (let round = 0; round < MAX_RESET_ROUNDS; round++) {
      if (!(await this.users.removeUnconfirmedPassword(userId))) {
        const now = await this.users.findById(userId);
        if (now?.emailConfirmed) return; // another sign-in just finished it
        await this.notices.forget(userId); // deleted during an earlier round
        throw new UnauthorizedException("Could not establish account");
      }
      await this.sessions.destroyAllForUser(userId);
      await this.resets.run(userId);
      await this.notices.remember(userId);
      if (await this.users.confirmEmail(userId)) return;
    }
    throw new UnauthorizedException(
      "Could not finish signing in. Please try again.",
    );
  }
}
