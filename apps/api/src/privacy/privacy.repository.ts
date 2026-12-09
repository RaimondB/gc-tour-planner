// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable } from "@nestjs/common";
import type { Database } from "@gctp/db";
import { sql, type Kysely, type Transaction } from "kysely";
import { KYSELY } from "../database/database.tokens.js";
import { PERSONAL_DATA, type PersonalDataTable } from "./personal-data.js";

export interface ConsentRow {
  purpose: string;
  policy_version: string;
  granted_at: Date;
}

/** Identifier for SQL built from the fixed PERSONAL_DATA list (never user input). */
const ident = (name: string) => sql.id(name);

@Injectable()
export class PrivacyRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<Database>) {}

  // ---- consents -------------------------------------------------------------

  async activeConsents(userId: string): Promise<ConsentRow[]> {
    return this.db
      .selectFrom("user_consents")
      .select(["purpose", "policy_version", "granted_at"])
      .where("user_id", "=", userId)
      .where("withdrawn_at", "is", null)
      .execute();
  }

  /** Grant (idempotent: an active grant is kept as it is). */
  async grant(
    userId: string,
    purpose: string,
    policyVersion: string,
  ): Promise<void> {
    await this.db
      .insertInto("user_consents")
      .values({ user_id: userId, purpose, policy_version: policyVersion })
      .onConflict((oc) =>
        oc
          .columns(["user_id", "purpose"])
          .where("withdrawn_at", "is", null)
          .doNothing(),
      )
      .execute();
  }

  /** Withdraw and run the purpose's purge in one transaction; false when not granted. */
  async withdraw(
    userId: string,
    purpose: string,
    purge: (trx: Transaction<Database>) => Promise<void>,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const res = await trx
        .updateTable("user_consents")
        .set({ withdrawn_at: new Date() })
        .where("user_id", "=", userId)
        .where("purpose", "=", purpose)
        .where("withdrawn_at", "is", null)
        .executeTakeFirst();
      if (Number(res.numUpdatedRows) === 0) return false;
      await purge(trx);
      return true;
    });
  }

  async markSeen(userId: string, version: string): Promise<void> {
    await this.db
      .updateTable("users")
      .set({ privacy_version_seen: version })
      .where("id", "=", userId)
      .execute();
  }

  async seenVersion(userId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom("users")
      .select("privacy_version_seen")
      .where("id", "=", userId)
      .executeTakeFirst();
    return row?.privacy_version_seen ?? null;
  }

  // ---- export -----------------------------------------------------------------

  /**
   * All rows of every personal-data table for the user, as JSON objects:
   * geography columns as GeoJSON, omitted columns removed. Built from the fixed
   * PERSONAL_DATA list; the only value parameter is the user id.
   */
  async exportAll(userId: string): Promise<Record<string, unknown[]>> {
    const out: Record<string, unknown[]> = {};
    for (const t of PERSONAL_DATA)
      out[t.table] = await this.exportTable(t, userId);
    return out;
  }

  private async exportTable(
    t: PersonalDataTable,
    userId: string,
  ): Promise<unknown[]> {
    const geo = await sql<{ column_name: string }>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ${t.table} AND udt_name IN ('geography', 'geometry')
    `.execute(this.db);
    const drop = [...(t.omit ?? []), ...geo.rows.map((r) => r.column_name)];
    const geoJson = geo.rows.length
      ? sql`|| jsonb_build_object(${sql.join(
          geo.rows.map(
            (r) =>
              sql`${r.column_name}::text, ST_AsGeoJSON(t.${ident(r.column_name)})::jsonb`,
          ),
        )})`
      : sql``;
    const where =
      "column" in t.owner
        ? sql`t.${ident(t.owner.column)} = ${userId}`
        : sql`t.${ident(t.owner.via)} IN (SELECT id FROM ${ident(t.owner.parentTable)} WHERE ${ident(t.owner.parentOwner)} = ${userId})`;
    const res = await sql<{ row: unknown }>`
      SELECT (to_jsonb(t) - ${sql.val(drop)}::text[]) ${geoJson} AS row
      FROM ${ident(t.table)} t
      WHERE ${where}
    `.execute(this.db);
    return res.rows.map((r) => r.row);
  }

  // ---- deletion ---------------------------------------------------------------

  async uploadIds(userId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom("gpx_uploads")
      .select("id")
      .where("owner_id", "=", userId)
      .execute();
    return rows.map((r) => String(r.id));
  }

  /** Deletes the user; every user-owned table cascades. */
  async deleteUser(userId: string): Promise<boolean> {
    const res = await this.db
      .deleteFrom("users")
      .where("id", "=", userId)
      .executeTakeFirst();
    return Number(res.numDeletedRows) === 1;
  }
}
