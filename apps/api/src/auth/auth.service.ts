// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { Auth } from "@gctp/shared";
import type { AuthUser } from "./auth.types.js";
import type { GoogleProfile } from "./google-oauth.service.js";
import { LoginLimiterService } from "./login-limiter.service.js";
import { PasswordService } from "./password.service.js";
import { SessionService } from "./session.service.js";
import { UsersRepository, type UserRow } from "./users.repository.js";

/** A freshly established session, returned to the controller to set cookies. */
export interface EstablishedSession {
  user: AuthUser;
  sessionId: string;
  csrf: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersRepository,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly limiter: LoginLimiterService,
  ) {}

  private toAuthUser(row: UserRow): AuthUser {
    return {
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      isAdmin: row.isAdmin,
    };
  }

  private async establish(user: AuthUser): Promise<EstablishedSession> {
    const { sessionId, csrf } = await this.sessions.create(user);
    return { user, sessionId, csrf };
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
    if (!row) {
      throw new ConflictException("Email already registered");
    }
    return this.establish(this.toAuthUser(row));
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

    await this.limiter.reset("login", input.email);
    return this.establish(this.toAuthUser(row));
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
   */
  async setPassword(
    userId: string,
    input: Auth.SetPasswordInput,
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
    await this.users.setPasswordHash(userId, newHash);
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
   * never silently link to or create an account.
   */
  async oauthLogin(profile: GoogleProfile): Promise<EstablishedSession> {
    if (!profile.emailVerified) {
      throw new UnauthorizedException("Google email is not verified");
    }

    const existing = await this.users.findByEmail(profile.email);
    if (existing) return this.establish(this.toAuthUser(existing));

    const displayName =
      profile.name?.trim() || profile.email.split("@")[0] || profile.email;
    const created = await this.users.create({
      email: profile.email,
      displayName,
      passwordHash: null,
    });
    // On a create race (concurrent first sign-in), fall back to the now-present row.
    const row = created ?? (await this.users.findByEmail(profile.email));
    if (!row) throw new UnauthorizedException("Could not establish account");
    return this.establish(this.toAuthUser(row));
  }
}
