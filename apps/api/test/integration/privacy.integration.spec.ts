// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Privacy controls (FR-P13–FR-P16, ADR-0045) against real PostGIS: the
// personal-data inventory matches the schema's foreign keys, the export holds
// every owned row and no secrets, consents keep their history and purge on
// withdrawal, and deleting an account leaves nothing of the user behind.

import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { Privacy, Tours } from "@gctp/shared";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PasswordService } from "../../src/auth/password.service.js";
import type { ResetNoticeService } from "../../src/auth/reset-notice.service.js";
import type { SessionService } from "../../src/auth/session.service.js";
import { UsersRepository } from "../../src/auth/users.repository.js";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import type { GpxStorageService } from "../../src/gpx/gpx-storage.service.js";
import {
  NOT_EXPORTED,
  PERSONAL_DATA,
} from "../../src/privacy/personal-data.js";
import { PrivacyRepository } from "../../src/privacy/privacy.repository.js";
import {
  ConsentPurgeRegistry,
  PrivacyService,
} from "../../src/privacy/privacy.service.js";
import { SavedToursRepository } from "../../src/saved-tours/saved-tours.repository.js";
import { SavedToursService } from "../../src/saved-tours/saved-tours.service.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

/** Every (table, column) with a foreign key to users.id. */
async function userForeignKeys(
  pg: PostgresFixture,
): Promise<{ table: string; column: string }[]> {
  const res = await sql<{ table: string; column: string }>`
    SELECT kcu.table_name AS table, kcu.column_name AS column
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
    JOIN information_schema.constraint_column_usage ccu
      ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
    WHERE tc.constraint_type = 'FOREIGN KEY' AND ccu.table_name = 'users' AND ccu.column_name = 'id'
  `.execute(pg.db);
  return res.rows;
}

class FakeFiles {
  deleted: string[] = [];
  async delete(id: string): Promise<void> {
    this.deleted.push(id);
  }
}

class FakeSessions {
  destroyedFor: string[] = [];
  async destroyAllForUser(id: string): Promise<number> {
    this.destroyedFor.push(id);
    return 1;
  }
}

describe("privacy controls (ADR-0045, PostGIS via Testcontainers)", () => {
  let pg: PostgresFixture;
  let service: PrivacyService;
  let registry: ConsentPurgeRegistry;
  let files: FakeFiles;
  let sessions: FakeSessions;
  const noticesForgottenFor: string[] = [];
  const passwords = new PasswordService();

  async function seedUser(
    email: string,
    password: string | null,
  ): Promise<string> {
    const users = new UsersRepository(pg.db);
    const u = await users.create({
      email,
      displayName: email.split("@")[0]!,
      passwordHash: password ? await passwords.hash(password) : null,
    });
    const id = u!.id;
    const upload = await pg.db
      .insertInto("gpx_uploads")
      .values({ owner_id: id, filename: "pq.gpx", status: "done", error: null })
      .returning("id")
      .executeTakeFirstOrThrow();
    const cache = await pg.db
      .insertInto("caches")
      .values({
        owner_id: id,
        source: "gpx",
        source_id: `GC${email.length}${id.slice(0, 4)}`,
        code: `GCP${id.slice(0, 4).toUpperCase()}`,
        type: "Traditional",
        name: "Privacy test cache",
        location: sql<string>`ST_SetSRID(ST_MakePoint(5.9, 51.9), 4326)::geography`,
        raw: { test: true },
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const cacheId = Number(cache.id);
    await pg.db
      .insertInto("cache_attributes")
      .values({ cache_id: cacheId, attr_id: 1, positive: true })
      .execute();
    await pg.db
      .insertInto("additional_waypoints")
      .values({
        cache_id: cacheId,
        type: "Parking Area",
        location: sql<string>`ST_SetSRID(ST_MakePoint(5.901, 51.901), 4326)::geography`,
        note: null,
      })
      .execute();
    await pg.db
      .insertInto("cache_finds")
      .values({ cache_id: cacheId, user_id: id, source: "manual" })
      .execute();
    const plan: Tours.PlanResult = {
      orderedCacheIds: [cacheId],
      droppedCacheIds: [],
      polyline: {
        type: "LineString",
        coordinates: [
          [5.9, 51.9],
          [5.901, 51.901],
          [5.9, 51.9],
        ],
      },
      totals: { meters: 300, seconds: 300, visitMinutes: 5 },
      parking: {
        type: "user",
        point: { type: "Point", coordinates: [5.9, 51.9] },
        reason: "test",
        fallback: false,
      },
      scoreBreakdown: {},
      legs: [],
    };
    const tour = await new SavedToursService(
      new SavedToursRepository(pg.db),
      new CachesRepository(pg.db),
    ).save(id, {
      name: "Privacy tour",
      plan,
    });
    await pg.db
      .insertInto("activities")
      .values({
        owner_id: id,
        tour_id: tour.id,
        started_at: new Date("2026-12-13T09:00:00Z"),
        ended_at: new Date("2026-12-13T09:05:00Z"),
        source: "gpx",
        name: "Walk",
        points: sql`${JSON.stringify([
          [0, 5.9, 51.9],
          [300, 5.901, 51.901],
        ])}::jsonb` as unknown as number[][],
        geom: sql<string>`ST_GeomFromText('LINESTRING(5.9 51.9, 5.901 51.901)', 4326)::geography`,
        stats: sql`'{}'::jsonb` as unknown as Record<string, unknown>,
      })
      .execute();
    await pg.db
      .insertInto("dismissed_walks")
      .values({ owner_id: id, source: "garmin", external_id: "123456" })
      .execute();
    await pg.db
      .insertInto("route_profiles")
      .values({
        owner_id: id,
        name: `Mine ${email}`,
        description: null,
        settings: {},
      })
      .execute();
    await pg.db
      .insertInto("landuse_profiles")
      .values({
        id: sql<string>`gen_random_uuid()`,
        owner_id: id,
        name: `LU ${email}`,
        description: null,
        kinds: sql`${JSON.stringify(["forest"])}::jsonb` as unknown as string[],
      })
      .execute();
    await pg.db
      .insertInto("adventure_lab_sync_areas")
      .values({
        owner_id: id,
        area: sql`ST_Buffer(ST_SetSRID(ST_MakePoint(5.66, 52.04), 4326)::geography, 1000)::geometry`,
      })
      .execute();
    await pg.db
      .insertInto("device_tokens")
      .values({
        user_id: id,
        name: "Fenix",
        token_hash: `hash-${id}`,
        scopes: ["device:tours:read"],
      })
      .execute();
    // A region request made with the account's email (FR-R2; no FK).
    await pg.db
      .insertInto("region_requests")
      .values({
        email: email.toUpperCase(),
        center: sql`ST_SetSRID(ST_MakePoint(4.4, 50.9), 4326)::geography`,
        radius_m: 20_000,
        withdraw_hash: `wd-${id}`,
        consent_version: "test",
      })
      .execute();
    await pg.db
      .insertInto("device_pairings")
      .values({
        device_code_hash: `dc-${id}`,
        user_code: `BBBB-${id.slice(0, 4)}`.toUpperCase(),
        expires_at: new Date(Date.now() + 600_000),
        approved_by: id,
        device_name: "GPSMAP",
      })
      .execute();
    await pg.db
      .insertInto("user_consents")
      .values({
        user_id: id,
        purpose: "walks",
        policy_version: Privacy.PRIVACY_VERSION,
      })
      .execute();
    void upload;
    return id;
  }

  beforeAll(async () => {
    pg = await startPostgres();
    registry = new ConsentPurgeRegistry();
    files = new FakeFiles();
    sessions = new FakeSessions();
    service = new PrivacyService(
      new PrivacyRepository(pg.db),
      registry,
      new UsersRepository(pg.db),
      passwords,
      sessions as unknown as SessionService,
      {
        forget: async (id: string) => void noticesForgottenFor.push(id),
      } as unknown as ResetNoticeService,
      files as unknown as GpxStorageService,
      {
        controller: "Example Operator",
        contact: "privacy@example.org",
        hosting: "EU",
        logRetentionDays: 30,
        backupRetentionDays: 90,
        adventureLabsHost: "labs.example.org",
        googleSignIn: false,
        garminSync: false,
      },
    );
  }, 120_000);

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("the personal-data inventory covers every table with a foreign key to users", async () => {
    const fkTables = new Set((await userForeignKeys(pg)).map((f) => f.table));
    const covered = new Set([
      ...PERSONAL_DATA.filter(
        (t) => "column" in t.owner && t.table !== "users",
      ).map((t) => t.table),
      ...Object.keys(NOT_EXPORTED),
    ]);
    expect([...fkTables].sort()).toEqual([...covered].sort());
  });

  it("exports every owned row, geography as GeoJSON, and no secrets or other users' rows", async () => {
    const me = await seedUser("export-me@gctp.local", "correct horse battery");
    await seedUser("export-other@gctp.local", null);
    const data = (await service.exportData(me)) as {
      tables: Record<string, Record<string, unknown>[]>;
    };

    for (const t of PERSONAL_DATA) {
      expect(data.tables[t.table]!.length, t.table).toBeGreaterThan(0);
    }
    const user = data.tables.users![0]!;
    expect(user.email).toBe("export-me@gctp.local");
    expect(user).not.toHaveProperty("password_hash");
    expect(data.tables.device_tokens![0]).not.toHaveProperty("token_hash");
    expect(data.tables.region_requests![0]).not.toHaveProperty("withdraw_hash");
    expect(data.tables.region_requests![0]!.center).toMatchObject({
      type: "Point",
    });
    expect(data.tables.tours![0]).not.toHaveProperty("preview_image");
    expect(data.tables.caches![0]!.location).toMatchObject({ type: "Point" });
    expect(JSON.stringify(data)).not.toContain("export-other@gctp.local");
    expect(data.tables.caches!.every((c) => c.owner_id === me)).toBe(true);
  });

  it("consents: granted once, withdrawn with a purge in the same transaction, history kept", async () => {
    const me = await seedUser("consent@gctp.local", null);
    let purgedFor: string | null = null;
    registry.register("walks", async (userId, trx) => {
      purgedFor = userId;
      await trx
        .selectFrom("users")
        .select("id")
        .where("id", "=", userId)
        .execute();
    });

    expect((await service.consents(me))[0]).toMatchObject({
      purpose: "walks",
      granted: true,
    });
    await service.grant(me, "walks"); // already granted: no second active row
    const withdrawn = await service.withdraw(me, "walks");
    expect(withdrawn[0]).toMatchObject({ granted: false, grantedAt: null });
    expect(purgedFor).toBe(me);
    await expect(service.withdraw(me, "walks")).rejects.toBeInstanceOf(
      NotFoundException,
    );

    await service.grant(me, "walks");
    const rows = await pg.db
      .selectFrom("user_consents")
      .selectAll()
      .where("user_id", "=", me)
      .execute();
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.withdrawn_at === null)).toHaveLength(1);
  });

  it("new accounts have seen the current policy; markSeen only accepts the current version", async () => {
    const me = await seedUser("seen@gctp.local", null);
    expect(await service.seenVersion(me)).toBe(Privacy.PRIVACY_VERSION);
    await pg.db
      .updateTable("users")
      .set({ privacy_version_seen: null })
      .where("id", "=", me)
      .execute();
    expect(await service.seenVersion(me)).toBeNull();
    await expect(service.markSeen(me, "1999-01-01")).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await service.markSeen(me, Privacy.PRIVACY_VERSION);
    expect(await service.seenVersion(me)).toBe(Privacy.PRIVACY_VERSION);
  });

  it("deleting an account needs the email and the password, then leaves nothing of the user", async () => {
    const me = await seedUser("delete-me@gctp.local", "correct horse battery");
    const other = await seedUser("delete-other@gctp.local", null);
    const myUploads = await new PrivacyRepository(pg.db).uploadIds(me);

    await expect(
      service.deleteAccount(me, {
        email: "someone@else",
        password: "correct horse battery",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.deleteAccount(me, {
        email: "delete-me@gctp.local",
        password: "wrong",
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.deleteAccount(me, { email: "delete-me@gctp.local" }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await service.deleteAccount(me, {
      email: " Delete-Me@gctp.local ",
      password: "correct horse battery",
    });

    for (const fk of await userForeignKeys(pg)) {
      const n = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM ${sql.id(fk.table)} WHERE ${sql.id(fk.column)} = ${me}
      `.execute(pg.db);
      expect(n.rows[0]!.n, `${fk.table}.${fk.column}`).toBe(0);
    }
    const user = await pg.db
      .selectFrom("users")
      .select("id")
      .where("id", "=", me)
      .executeTakeFirst();
    expect(user).toBeUndefined();
    expect(files.deleted).toEqual(expect.arrayContaining(myUploads));
    // Region requests have no FK: matched by email, the other user's kept.
    const requests = await pg.db
      .selectFrom("region_requests")
      .select("email")
      .execute();
    expect(requests.map((r) => r.email.toLowerCase())).not.toContain(
      "delete-me@gctp.local",
    );
    expect(requests.map((r) => r.email.toLowerCase())).toContain(
      "delete-other@gctp.local",
    );
    // Journaled, so a restored backup can delete the account again.
    const journal = await pg.db
      .selectFrom("account_deletions")
      .select("user_id")
      .where("user_id", "=", me)
      .executeTakeFirst();
    expect(journal?.user_id).toBe(me);
    expect(sessions.destroyedFor).toContain(me);
    expect(noticesForgottenFor).toContain(me);

    // The other account is untouched.
    const theirs = await pg.db
      .selectFrom("tours")
      .select("id")
      .where("owner_id", "=", other)
      .execute();
    expect(theirs).toHaveLength(1);
  });

  it("a Google-only account (no password) is deleted with the typed email alone", async () => {
    const me = await seedUser("google-only@gctp.local", null);
    await service.deleteAccount(me, { email: "google-only@gctp.local" });
    const user = await pg.db
      .selectFrom("users")
      .select("id")
      .where("id", "=", me)
      .executeTakeFirst();
    expect(user).toBeUndefined();
  });

  it("prunes journal entries older than the backup retention on the next deletion", async () => {
    const old = "00000000-0000-4000-8000-0000000000aa";
    await pg.db
      .insertInto("account_deletions")
      .values({
        user_id: old,
        deleted_at: new Date(Date.now() - 91 * 86_400_000),
      })
      .execute();
    const me = await seedUser("prune-trigger@gctp.local", null);
    await service.deleteAccount(me, { email: "prune-trigger@gctp.local" });
    const rows = await pg.db
      .selectFrom("account_deletions")
      .select("user_id")
      .execute();
    expect(rows.map((r) => r.user_id)).not.toContain(old);
    expect(rows.map((r) => r.user_id)).toContain(me);
  });

  it("publishes the enforced retention values with the policy", () => {
    expect(service.policy()).toMatchObject({
      version: Privacy.PRIVACY_VERSION,
      logRetentionDays: 30,
      backupRetentionDays: 90,
      services: {
        adventureLabs: "labs.example.org",
        googleSignIn: false,
        garminSync: false,
      },
    });
  });
});
