// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import type { Database } from "@gctp/db";
import { Privacy } from "@gctp/shared";
import type { Kysely } from "kysely";
import { KYSELY } from "../database/database.tokens.js";

export interface UserRow {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string | null;
  /** Google has confirmed the address (FR-P5b). */
  emailConfirmed: boolean;
  isAdmin: boolean;
  /** Public GC account GUID for Lab2Gpx completion (FR-I19); null when unset. */
  gcUserGuid: string | null;
  /** Which finds count as found (ADR-0057). */
  foundSource: "gctp" | "official";
}

/** Postgres unique-violation SQLSTATE. */
const UNIQUE_VIOLATION = "23505";

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === UNIQUE_VIOLATION
  );
}

/**
 * Data access for the `users` table. The table already exists from the init
 * migration; M6-α is the first code to write `password_hash`. `email` is
 * `CITEXT UNIQUE`, so lookups and the duplicate check are case-insensitive.
 */
@Injectable()
export class UsersRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<Database>) {}

  async findByEmail(email: string): Promise<UserRow | undefined> {
    const row = await this.db
      .selectFrom("users")
      .select([
        "id",
        "email",
        "display_name",
        "password_hash",
        "email_confirmed",
        "is_admin",
        "gc_user_guid",
        "found_source",
      ])
      .where("email", "=", email)
      .executeTakeFirst();
    return row ? this.toRow(row) : undefined;
  }

  async findById(id: string): Promise<UserRow | undefined> {
    const row = await this.db
      .selectFrom("users")
      .select([
        "id",
        "email",
        "display_name",
        "password_hash",
        "email_confirmed",
        "is_admin",
        "gc_user_guid",
        "found_source",
      ])
      .where("id", "=", id)
      .executeTakeFirst();
    return row ? this.toRow(row) : undefined;
  }

  /**
   * Insert a user. Returns null on a duplicate-email race (caller maps to 409)
   * rather than leaking the raw DB error.
   */
  async create(input: {
    email: string;
    displayName: string;
    passwordHash: string | null;
    /** True only when Google confirmed the address (FR-P5b). */
    emailConfirmed?: boolean;
  }): Promise<UserRow | null> {
    try {
      const row = await this.db
        .insertInto("users")
        .values({
          email: input.email,
          display_name: input.displayName,
          password_hash: input.passwordHash,
          email_confirmed: input.emailConfirmed ?? false,
          // A new account is shown the current policy at sign-up (FR-P13).
          privacy_version_seen: Privacy.PRIVACY_VERSION,
        })
        .returning([
          "id",
          "email",
          "display_name",
          "password_hash",
          "email_confirmed",
          "is_admin",
          "gc_user_guid",
          "found_source",
        ])
        .executeTakeFirstOrThrow();
      return this.toRow(row);
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  /**
   * Set (or replace) a user's password hash, only while the account is as it was
   * read: the same hash (null counts too: an OAuth-only account gains its first
   * password) and the same `emailConfirmed`, so that a first Google sign-in in
   * between wins. False when it changed.
   */
  async replacePasswordHash(
    read: Pick<UserRow, "id" | "passwordHash" | "emailConfirmed">,
    passwordHash: string,
  ): Promise<boolean> {
    const res = await this.db
      .updateTable("users")
      .set({ password_hash: passwordHash })
      .where("id", "=", read.id)
      .where("password_hash", "is not distinct from", read.passwordHash)
      .where("email_confirmed", "=", read.emailConfirmed)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) === 1;
  }

  /**
   * Remove the password of an account whose address isn't confirmed yet
   * (FR-P5b). False when there is no such account (any more).
   */
  async removeUnconfirmedPassword(id: string): Promise<boolean> {
    const res = await this.db
      .updateTable("users")
      .set({ password_hash: null })
      .where("id", "=", id)
      .where("email_confirmed", "=", false)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) === 1;
  }

  /**
   * Record that Google confirmed the address, only while the account has no
   * password (FR-P5b). False when one was set in the meantime.
   */
  async confirmEmail(id: string): Promise<boolean> {
    const res = await this.db
      .updateTable("users")
      .set({ email_confirmed: true })
      .where("id", "=", id)
      .where("password_hash", "is", null)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) === 1;
  }

  /**
   * Set (or clear) the user's public Geocaching account GUID (FR-I19). Pass
   * `null` to clear it. Stored verbatim — it's a public identifier, not a secret.
   */
  async setGcUserGuid(id: string, gcUserGuid: string | null): Promise<void> {
    await this.db
      .updateTable("users")
      .set({ gc_user_guid: gcUserGuid })
      .where("id", "=", id)
      .execute();
  }

  /** Which finds count as found for this user (ADR-0057). */
  async setFoundSource(
    id: string,
    foundSource: "gctp" | "official",
  ): Promise<void> {
    await this.db
      .updateTable("users")
      .set({ found_source: foundSource })
      .where("id", "=", id)
      .execute();
  }

  private toRow(row: {
    id: string;
    email: string;
    display_name: string;
    password_hash: string | null;
    email_confirmed: boolean;
    is_admin: boolean;
    gc_user_guid: string | null;
    found_source: "gctp" | "official";
  }): UserRow {
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      passwordHash: row.password_hash,
      emailConfirmed: row.email_confirmed,
      isAdmin: row.is_admin,
      gcUserGuid: row.gc_user_guid,
      foundSource: row.found_source,
    };
  }
}
