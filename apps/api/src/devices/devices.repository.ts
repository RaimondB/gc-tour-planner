// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import type { Database } from "@gctp/db";
import { type Kysely, sql, type Transaction } from "kysely";
import { KYSELY } from "../database/database.tokens.js";

export interface DeviceTokenRow {
  id: string;
  user_id: string;
  name: string;
  scopes: string[];
  created_at: Date;
  last_used_at: Date | null;
}

export interface DevicePairingRow {
  id: string;
  expires_at: Date;
  approved_by: string | null;
  device_name: string | null;
}

/** Device tokens + pending pairings (FR-D1). Hashes only — never a raw secret. */
@Injectable()
export class DevicesRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<Database>) {}

  // ---- pairings -------------------------------------------------------------

  async deleteExpiredPairings(now: Date): Promise<void> {
    await this.db
      .deleteFrom("device_pairings")
      .where("expires_at", "<", now)
      .execute();
  }

  /** Pairings not yet expired, all users. */
  async countLivePairings(now: Date): Promise<number> {
    const row = await this.db
      .selectFrom("device_pairings")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("expires_at", ">", now)
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }

  /** Inserts a pairing; false when the user code is already taken (retry with another). */
  async insertPairing(p: {
    deviceCodeHash: string;
    userCode: string;
    deviceModel: string | null;
    expiresAt: Date;
  }): Promise<boolean> {
    const res = await this.db
      .insertInto("device_pairings")
      .values({
        device_code_hash: p.deviceCodeHash,
        user_code: p.userCode,
        device_model: p.deviceModel,
        expires_at: p.expiresAt,
      })
      .onConflict((oc) => oc.column("user_code").doNothing())
      .executeTakeFirst();
    return Number(res.numInsertedOrUpdatedRows ?? 0n) === 1;
  }

  /**
   * Approve a live, not-yet-approved pairing by its user code, while the user is
   * still signed in. Takes turns with {@link disconnectAll}: an approval written
   * before it is dropped there, one that comes later finds the session ended.
   */
  async approvePairing(
    userCode: string,
    userId: string,
    deviceName: string,
    now: Date,
    signedIn: () => Promise<boolean>,
  ): Promise<"approved" | "unknown-code" | "signed-out"> {
    return this.db.transaction().execute(async (trx) => {
      await this.lockUser(trx, userId);
      if (!(await signedIn())) return "signed-out";
      const res = await trx
        .updateTable("device_pairings")
        .set({ approved_by: userId, device_name: deviceName })
        .where("user_code", "=", userCode)
        .where("expires_at", ">", now)
        .where("approved_by", "is", null)
        .executeTakeFirst();
      return Number(res.numUpdatedRows) === 1 ? "approved" : "unknown-code";
    });
  }

  /**
   * Drop the pairings the user approved, then revoke their tokens (FR-P5b). In
   * that order: a poll that swaps a pairing for a token meanwhile makes the
   * delete wait, and the revoke then sees the new token. The user's sessions
   * must have ended before (see {@link approvePairing}).
   */
  async disconnectAll(userId: string, now: Date): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.lockUser(trx, userId);
      await trx
        .deleteFrom("device_pairings")
        .where("approved_by", "=", userId)
        .execute();
      await trx
        .updateTable("device_tokens")
        .set({ revoked_at: now })
        .where("user_id", "=", userId)
        .where("revoked_at", "is", null)
        .execute();
    });
  }

  /** NO KEY: a poll that inserts a token for this user must not wait for it. */
  private async lockUser(
    trx: Transaction<Database>,
    userId: string,
  ): Promise<void> {
    await trx
      .selectFrom("users")
      .select("id")
      .where("id", "=", userId)
      .forNoKeyUpdate()
      .execute();
  }

  async findPairing(deviceCodeHash: string): Promise<DevicePairingRow | null> {
    const row = await this.db
      .selectFrom("device_pairings")
      .select(["id", "expires_at", "approved_by", "device_name"])
      .where("device_code_hash", "=", deviceCodeHash)
      .executeTakeFirst();
    return row ?? null;
  }

  /**
   * Swap an approved pairing for a token in one transaction: the pairing row is
   * deleted (a device code is single-use) and the token row inserted.
   */
  async completePairing(
    pairingId: string,
    token: {
      userId: string;
      name: string;
      tokenHash: string;
      scopes: string[];
    },
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const del = await trx
        .deleteFrom("device_pairings")
        .where("id", "=", pairingId)
        .executeTakeFirst();
      if (Number(del.numDeletedRows) !== 1) return false; // a concurrent poll won
      await trx
        .insertInto("device_tokens")
        .values({
          user_id: token.userId,
          name: token.name,
          token_hash: token.tokenHash,
          scopes: token.scopes,
        })
        .execute();
      return true;
    });
  }

  async deletePairing(pairingId: string): Promise<void> {
    await this.db
      .deleteFrom("device_pairings")
      .where("id", "=", pairingId)
      .execute();
  }

  // ---- tokens ---------------------------------------------------------------

  /**
   * Active token by hash; stamps last_used_at (at most once a minute). A token
   * last used (or, never used, created) before `idleSince` is refused.
   */
  async useToken(
    tokenHash: string,
    now: Date,
    idleSince: Date,
  ): Promise<DeviceTokenRow | null> {
    const row = await this.db
      .selectFrom("device_tokens")
      .select(["id", "user_id", "name", "scopes", "created_at", "last_used_at"])
      .where("token_hash", "=", tokenHash)
      .where("revoked_at", "is", null)
      .where(sql<Date>`coalesce(last_used_at, created_at)`, ">=", idleSince)
      .executeTakeFirst();
    if (!row) return null;
    if (
      !row.last_used_at ||
      now.getTime() - row.last_used_at.getTime() > 60_000
    ) {
      await this.db
        .updateTable("device_tokens")
        .set({ last_used_at: now })
        .where("id", "=", row.id)
        .execute();
    }
    return row;
  }

  async listActive(userId: string, idleSince: Date): Promise<DeviceTokenRow[]> {
    return this.db
      .selectFrom("device_tokens")
      .select(["id", "user_id", "name", "scopes", "created_at", "last_used_at"])
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .where(sql<Date>`coalesce(last_used_at, created_at)`, ">=", idleSince)
      .orderBy("created_at", "desc")
      .execute();
  }

  async revoke(userId: string, id: string, now: Date): Promise<boolean> {
    const res = await this.db
      .updateTable("device_tokens")
      .set({ revoked_at: now })
      .where("id", "=", id)
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) === 1;
  }
}
