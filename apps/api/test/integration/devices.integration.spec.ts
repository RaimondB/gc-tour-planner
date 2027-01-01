// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Garmin companion (FR-D1/FR-D2, ADR-0043): device-code pairing, per-device
// hashed tokens, the device guard, and the owner-scoped device tour API —
// against real PostGIS.

import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Devices, Gpx, Tours } from "@gctp/shared";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccountResetRegistry } from "../../src/auth/account-reset.registry.js";
import type { SessionService } from "../../src/auth/session.service.js";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import type { CourseRequest } from "../../src/devices/course-geometry.js";
import type { CourseService } from "../../src/devices/course-service.client.js";
import {
  DeviceAuthGuard,
  DeviceScope,
} from "../../src/devices/device-auth.guard.js";
import {
  DEVICE_TOKEN_IDLE_DAYS,
  DevicePairingService,
  MAX_LIVE_PAIRINGS,
  hashSecret,
} from "../../src/devices/device-pairing.service.js";
import { DeviceToursService } from "../../src/devices/device-tours.service.js";
import { DevicesRepository } from "../../src/devices/devices.repository.js";
import { SavedToursRepository } from "../../src/saved-tours/saved-tours.repository.js";
import { SavedToursService } from "../../src/saved-tours/saved-tours.service.js";
import { makeUser } from "./integration-helpers.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

class FakeCourseService implements CourseService {
  requests: CourseRequest[] = [];
  constructor(public enabled: boolean) {}
  async fit(req: CourseRequest): Promise<Buffer> {
    this.requests.push(req);
    return Buffer.from("FIT");
  }
}

function contextWith(
  authorization?: string,
  scope?: Devices.DeviceScope,
): {
  ctx: ExecutionContext;
  req: { headers: Record<string, string>; deviceActor?: unknown };
} {
  const req = { headers: authorization ? { authorization } : {} } as {
    headers: Record<string, string>;
    deviceActor?: unknown;
  };
  // A route handler, marked with the scope it needs (as @DeviceScope does).
  const handler = (): void => undefined;
  if (scope) DeviceScope(scope)(handler);
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => handler,
    getClass: () => Object,
  } as unknown as ExecutionContext;
  return { ctx, req };
}

describe("device pairing + device API (FR-D1/FR-D2, PostGIS via Testcontainers)", () => {
  let pg: PostgresFixture;
  let repo: DevicesRepository;
  let pairing: DevicePairingService;
  let guard: DeviceAuthGuard;
  let ownerId: string;
  let otherId: string;
  let tourId: string;
  let plan: Tours.PlanResult;

  beforeAll(async () => {
    pg = await startPostgres();
    ownerId = (
      await pg.db
        .insertInto("users")
        .values({ email: "dev@gctp.local", display_name: "Device Owner" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    otherId = (
      await pg.db
        .insertInto("users")
        .values({ email: "dev-other@gctp.local", display_name: "Other" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const cacheIds: number[] = [];
    for (const [code, lng, lat] of [
      ["GCDEV1", 5.9, 51.9005],
      ["GCDEV2", 5.902, 51.901],
    ] as const) {
      const row = await pg.db
        .insertInto("caches")
        .values({
          owner_id: ownerId,
          source: "gpx",
          source_id: code,
          code,
          type: "Traditional",
          name: `${code} test`,
          location: sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`,
          raw: { test: true },
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      cacheIds.push(Number(row.id));
    }
    plan = {
      orderedCacheIds: cacheIds,
      droppedCacheIds: [],
      polyline: {
        type: "LineString",
        coordinates: [
          [5.9, 51.9],
          [5.9, 51.901],
          [5.902, 51.901],
          [5.902, 51.9],
          [5.9, 51.9],
        ],
      },
      totals: { meters: 600, seconds: 600, visitMinutes: 10 },
      parking: {
        type: "user",
        point: { type: "Point", coordinates: [5.9, 51.9] },
        reason: "test",
        fallback: false,
      },
      scoreBreakdown: {},
      legs: [],
    };
    const saved = await new SavedToursService(
      new SavedToursRepository(pg.db),
      new CachesRepository(pg.db),
    ).save(ownerId, {
      name: "A rather long tour name for a small screen",
      plan,
    });
    tourId = saved.id;

    repo = new DevicesRepository(pg.db);
    // No request sessions here: google-sign-in.integration.spec covers those.
    pairing = new DevicePairingService(
      repo,
      {} as SessionService,
      new AccountResetRegistry(),
    );
    guard = new DeviceAuthGuard(repo, new Reflector());
  }, 120_000);

  afterAll(async () => {
    await stopPostgres(pg);
  });

  async function pairDevice(userId: string, name: string): Promise<string> {
    const p = await pairing.start({ model: "006-B4536-00" });
    await pairing.approve(userId, { userCode: p.userCode, name }, undefined);
    const t = await pairing.poll({ deviceCode: p.deviceCode });
    if (t.status !== "ok") throw new Error(`pairing failed: ${t.status}`);
    return t.token;
  }

  it("pairs: pending until approved, then a token exactly once", async () => {
    const p = await pairing.start({ model: "006-B4536-00" });
    expect(p.userCode).toMatch(Devices.USER_CODE_PATTERN);
    expect(p.interval).toBe(5);
    expect(await pairing.poll({ deviceCode: p.deviceCode })).toEqual({
      status: "pending",
    });

    // Typed loosely by a person: lower case, no dash.
    await pairing.approve(
      ownerId,
      {
        userCode: p.userCode.toLowerCase().replace("-", ""),
        name: "Fenix 8",
      },
      undefined,
    );
    const t = await pairing.poll({ deviceCode: p.deviceCode });
    expect(t.status).toBe("ok");
    // Spent: the same device code never yields a second token.
    expect(await pairing.poll({ deviceCode: p.deviceCode })).toEqual({
      status: "expired",
    });

    // Stored as a SHA-256 verifier, never the token itself.
    const stored = await pg.db
      .selectFrom("device_tokens")
      .select(["token_hash", "name", "scopes"])
      .where("user_id", "=", ownerId)
      .execute();
    const token = (t as { token: string }).token;
    expect(stored.map((r) => r.token_hash)).toContain(hashSecret(token));
    expect(stored.some((r) => r.token_hash === token)).toBe(false);
    expect(
      stored.find((r) => r.token_hash === hashSecret(token)),
    ).toMatchObject({
      name: "Fenix 8",
      scopes: ["device:tours:read", "device:walks:sync"],
    });
    expect(
      await guard.canActivate(
        contextWith(`Bearer ${token}`, "device:walks:sync").ctx,
      ),
    ).toBe(true);
  });

  it("refuses unknown, already approved and expired codes", async () => {
    await expect(
      pairing.approve(ownerId, { userCode: "BBBB-BBBB", name: "x" }, undefined),
    ).rejects.toBeInstanceOf(NotFoundException);

    const p = await pairing.start({});
    await pairing.approve(
      ownerId,
      { userCode: p.userCode, name: "first" },
      undefined,
    );
    // Someone else can't take over an approved code.
    await expect(
      pairing.approve(
        otherId,
        { userCode: p.userCode, name: "second" },
        undefined,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    const late = await pairing.start({});
    const afterExpiry = new Date(Date.now() + 11 * 60_000);
    await expect(
      pairing.approve(
        ownerId,
        { userCode: late.userCode, name: "late" },
        undefined,
        afterExpiry,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(
      await pairing.poll({ deviceCode: late.deviceCode }, afterExpiry),
    ).toEqual({
      status: "expired",
    });
    expect(await pairing.poll({ deviceCode: "x".repeat(43) })).toEqual({
      status: "expired",
    });
  });

  it("gives no token for an approved code collected after it expired", async () => {
    const p = await pairing.start({});
    await pairing.approve(
      ownerId,
      { userCode: p.userCode, name: "Collected late" },
      undefined,
    );
    const afterExpiry = new Date(Date.now() + 11 * 60_000);
    expect(
      await pairing.poll({ deviceCode: p.deviceCode }, afterExpiry),
    ).toEqual({ status: "expired" });
    expect(
      (await pairing.list(ownerId)).some((d) => d.name === "Collected late"),
    ).toBe(false);
  });

  it("the guard accepts an active token, then refuses it once revoked", async () => {
    const token = await pairDevice(ownerId, "GPSMAP 67i");
    const ok = contextWith(`Bearer ${token}`);
    expect(await guard.canActivate(ok.ctx)).toBe(true);
    expect(ok.req.deviceActor).toMatchObject({
      userId: ownerId,
      scopes: ["device:tours:read", "device:walks:sync"],
    });
    expect(
      await guard.canActivate(
        contextWith(`Bearer ${token}`, "device:walks:sync").ctx,
      ),
    ).toBe(true);

    await expect(guard.canActivate(contextWith().ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      guard.canActivate(contextWith("Bearer nope").ctx),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const devices = await pairing.list(ownerId);
    const gpsmap = devices.find((d) => d.name === "GPSMAP 67i")!;
    expect(gpsmap.lastUsedAt).not.toBeNull();
    // Another user can't revoke it.
    await expect(pairing.revoke(otherId, gpsmap.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await pairing.revoke(ownerId, gpsmap.id);
    await expect(
      guard.canActivate(contextWith(`Bearer ${token}`).ctx),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect((await pairing.list(ownerId)).some((d) => d.id === gpsmap.id)).toBe(
      false,
    );
  });

  it("refuses a route whose scope the token lacks with 403, not 401 (the watch unpairs on 401)", async () => {
    const token = await pairDevice(ownerId, "Old watch");
    // A token from before the walk-sync scope existed.
    await sql`UPDATE device_tokens SET scopes = '{device:tours:read}' WHERE name = 'Old watch'`.execute(
      pg.db,
    );
    expect(await guard.canActivate(contextWith(`Bearer ${token}`).ctx)).toBe(
      true,
    );
    await expect(
      guard.canActivate(
        contextWith(`Bearer ${token}`, "device:walks:sync").ctx,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("refuses a token unused for DEVICE_TOKEN_IDLE_DAYS and leaves it off the device list (FR-D1)", async () => {
    const day = 86_400_000;
    const ago = (days: number) => new Date(Date.now() - days * day);
    const idle = await pairDevice(ownerId, "Idle watch");
    const never = await pairDevice(ownerId, "Never-used watch");
    const recent = await pairDevice(ownerId, "Recent watch");
    const set = (name: string, created: Date, lastUsed: Date | null) =>
      pg.db
        .updateTable("device_tokens")
        .set({ created_at: created, last_used_at: lastUsed })
        .where("name", "=", name)
        .execute();
    await set("Idle watch", ago(400), ago(DEVICE_TOKEN_IDLE_DAYS + 1));
    await set("Never-used watch", ago(DEVICE_TOKEN_IDLE_DAYS + 1), null);
    await set("Recent watch", ago(400), ago(DEVICE_TOKEN_IDLE_DAYS - 1));

    for (const t of [idle, never]) {
      await expect(
        guard.canActivate(contextWith(`Bearer ${t}`).ctx),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(await guard.canActivate(contextWith(`Bearer ${recent}`).ctx)).toBe(
      true,
    );
    const names = (await pairing.list(ownerId)).map((d) => d.name);
    expect(names).toContain("Recent watch");
    expect(names).not.toContain("Idle watch");
    expect(names).not.toContain("Never-used watch");
  });

  it("refuses new pairings while MAX_LIVE_PAIRINGS are in progress (FR-D1)", async () => {
    await sql`DELETE FROM device_pairings`.execute(pg.db); // a known start
    await sql`
      INSERT INTO device_pairings (device_code_hash, user_code, expires_at)
      SELECT 'flood-' || g, 'FLOOD-' || g, now() + interval '5 minutes'
      FROM generate_series(1, ${MAX_LIVE_PAIRINGS}) g`.execute(pg.db);
    // Expired ones don't count (and are cleared on the way).
    await sql`
      INSERT INTO device_pairings (device_code_hash, user_code, expires_at)
      VALUES ('flood-old', 'FLOOD-OLD', now() - interval '1 minute')`.execute(
      pg.db,
    );
    try {
      await expect(pairing.start({})).rejects.toMatchObject({ status: 429 });
      await sql`DELETE FROM device_pairings WHERE device_code_hash = 'flood-1'`.execute(
        pg.db,
      );
      await expect(pairing.start({})).resolves.toMatchObject({
        interval: 5,
      });
    } finally {
      await sql`DELETE FROM device_pairings WHERE device_code_hash LIKE 'flood-%'`.execute(
        pg.db,
      );
    }
  });

  it("lists only the device owner's tours, compact and with short names", async () => {
    const tours = new DeviceToursService(
      new SavedToursRepository(pg.db),
      new FakeCourseService(true),
      new CachesRepository(pg.db),
    );
    const mine = await tours.list(ownerId);
    expect(mine.v).toBe(1);
    expect(mine.t).toHaveLength(1);
    const [id, name, meters, caches] = mine.t[0]!;
    expect(id).toBe(tourId);
    expect(name.length).toBeLessThanOrEqual(Devices.DEVICE_NAME_MAX);
    expect(name).toBe("A rat…creen 0.6k");
    expect(meters).toBe(600);
    expect(caches).toBe(2);
    // The start anchor (the plan's user parking point), [lat, lon].
    expect(mine.t[0]!.slice(6, 8)).toEqual([51.9, 5.9]);
    // The watch lists (nearly) the whole name; the course keeps the short one.
    expect(mine.t[0]![8]).toBe("A rather long tour n…for a small screen");
    expect((await tours.list(otherId)).t).toEqual([]);
  });

  it("lists not-walked tours, or those plus the walked ones, with walk counts (FR-D4)", async () => {
    const walker = (
      await pg.db
        .insertInto("users")
        .values({ email: "dev-walker@gctp.local", display_name: "Walker" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const saver = new SavedToursService(
      new SavedToursRepository(pg.db),
      new CachesRepository(pg.db),
    );
    const open = await saver.save(walker, { name: "Open loop", plan });
    const walked = await saver.save(walker, { name: "Walked loop", plan });
    for (const day of ["2026-12-01", "2026-12-08"]) {
      await pg.db
        .insertInto("activities")
        .values({
          owner_id: walker,
          tour_id: walked.id,
          started_at: new Date(`${day}T10:00:00Z`),
          ended_at: new Date(`${day}T12:00:00Z`),
          source: "gpx",
          points: JSON.stringify([]),
          geom: sql<string>`ST_GeogFromText('LINESTRING(5.9 51.9, 5.902 51.901)')`,
          stats: JSON.stringify({}),
        })
        .execute();
    }
    const tours = new DeviceToursService(
      new SavedToursRepository(pg.db),
      new FakeCourseService(true),
      new CachesRepository(pg.db),
    );
    const rows = async (mode?: Parameters<typeof tours.list>[1]) =>
      (await tours.list(walker, mode)).t.map(([id, , , , , w]) => [id, w]);

    expect(await rows("open")).toEqual([[open.id, 0]]);
    // Still to walk first, though the walked tour is newer.
    expect(await rows("both")).toEqual([
      [open.id, 0],
      [walked.id, 2],
    ]);
    // Without `w` (clients before FR-D4): simply newest first.
    expect(await rows()).toEqual([
      [walked.id, 2],
      [open.id, 0],
    ]);
  });

  it("counts a tour with all its caches found as done, without a walk (FR-D4, ADR-0057)", async () => {
    const user = await makeUser(pg.db);
    const [a, b, c] = await Promise.all(
      ["GCDONE1", "GCDONE2", "GCDONE3"].map(async (code) => {
        const row = await pg.db
          .insertInto("caches")
          .values({
            owner_id: user,
            source: "gpx",
            source_id: code,
            code,
            type: "Traditional",
            name: `${code} test`,
            location: sql<string>`ST_SetSRID(ST_MakePoint(5.9, 51.9005), 4326)::geography`,
            raw: { test: true },
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        return Number(row.id);
      }),
    );
    const repository = new SavedToursRepository(pg.db);
    const saver = new SavedToursService(
      repository,
      new CachesRepository(pg.db),
    );
    const save = (name: string, orderedCacheIds: number[]) =>
      saver.save(user, { name, plan: { ...plan, orderedCacheIds } });
    // Saved oldest to newest.
    const partly = await save("Partly found loop", [b!, c!]);
    const found = await save("Found loop", [a!, b!]);
    const walked = await save("Walked loop", [c!]);
    for (const day of ["2026-12-01", "2026-12-08"]) {
      await pg.db
        .insertInto("activities")
        .values({
          owner_id: user,
          tour_id: walked.id,
          started_at: new Date(`${day}T10:00:00Z`),
          ended_at: new Date(`${day}T12:00:00Z`),
          source: "gpx",
          points: JSON.stringify([]),
          geom: sql<string>`ST_GeogFromText('LINESTRING(5.9 51.9, 5.902 51.901)')`,
          stats: JSON.stringify({}),
        })
        .execute();
    }
    const tours = new DeviceToursService(
      repository,
      new FakeCourseService(true),
      new CachesRepository(pg.db),
    );
    const list = async (mode: Parameters<typeof tours.list>[1]) => {
      const { t, all, tag } = await tours.list(user, mode);
      return { rows: t.map(([id, , , , , w]) => [id, w]), all, tag };
    };
    const find = (cacheId: number) =>
      pg.db
        .insertInto("cache_finds")
        .values({ cache_id: cacheId, user_id: user, source: "manual" })
        .execute();

    await find(a!);
    const before = await list("open");
    expect(before.rows).toEqual([
      [found.id, 0],
      [partly.id, 0],
    ]);

    // Its last cache; the other tour still has one to find.
    await find(b!);
    const after = await list("open");
    expect(after.rows).toEqual([[partly.id, 0]]);
    expect(after.all).toBe(true);
    expect(after.tag).not.toBe(before.tag);
    // Done without a walk goes out as one walk; real walks keep their count.
    expect((await list("both")).rows).toEqual([
      [partly.id, 0],
      [walked.id, 2],
      [found.id, 1],
    ]);
    expect((await list("all")).rows).toEqual([
      [walked.id, 2],
      [found.id, 1],
      [partly.id, 0],
    ]);

    // The find taken back: the tour is to do again, as it was.
    await pg.db
      .deleteFrom("cache_finds")
      .where("cache_id", "=", b!)
      .where("user_id", "=", user)
      .execute();
    expect(await list("open")).toEqual(before);
  });

  describe("which caches and finds count for done (FR-D4, ADR-0057)", () => {
    /** A user's tour of two caches, the first found in GCTP only. */
    async function halfFoundTour() {
      const user = await makeUser(pg.db);
      const ids: number[] = [];
      for (const code of ["GCHALF1", "GCHALF2"]) {
        const row = await pg.db
          .insertInto("caches")
          .values({
            owner_id: user,
            source: "gpx",
            source_id: code,
            code,
            type: "Traditional",
            name: `${code} test`,
            location: sql<string>`ST_SetSRID(ST_MakePoint(5.9, 51.9005), 4326)::geography`,
            raw: { test: true },
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        ids.push(Number(row.id));
      }
      const repository = new SavedToursRepository(pg.db);
      const caches = new CachesRepository(pg.db);
      const tour = await new SavedToursService(repository, caches).save(user, {
        name: "Half found loop",
        plan: { ...plan, orderedCacheIds: ids },
      });
      const tours = new DeviceToursService(
        repository,
        new FakeCourseService(true),
        caches,
      );
      const find = (id: number) =>
        pg.db
          .insertInto("cache_finds")
          .values({ cache_id: id, user_id: user, source: "manual" })
          .execute();
      await find(ids[0]!);
      return {
        user,
        other: ids[1]!,
        find,
        toDo: [[tour.id, 0]],
        done: [[tour.id, 1]],
        rows: async (mode: Parameters<typeof tours.list>[1]) =>
          (await tours.list(user, mode)).t.map(([id, , , , , w]) => [id, w]),
      };
    }

    it("an archived cache isn't still to find; available again, it is", async () => {
      const { other, toDo, done, rows } = await halfFoundTour();
      const archive = (archived: boolean) =>
        pg.db
          .updateTable("caches")
          .set({ archived })
          .where("id", "=", other)
          .execute();
      expect(await rows("open")).toEqual(toDo);
      await archive(true);
      expect(await rows("open")).toEqual([]);
      expect(await rows("both")).toEqual(done);
      await archive(false);
      expect(await rows("open")).toEqual(toDo);
    });

    it("a cache gone from the user's data isn't still to find", async () => {
      const { other, toDo, done, rows } = await halfFoundTour();
      expect(await rows("open")).toEqual(toDo);
      await pg.db.deleteFrom("caches").where("id", "=", other).execute();
      expect(await rows("open")).toEqual([]);
      expect(await rows("both")).toEqual(done);
    });

    it("follows the user's choice of which finds count", async () => {
      const { user, other, find, toDo, done, rows } = await halfFoundTour();
      const count = (found_source: "gctp" | "official") =>
        pg.db
          .updateTable("users")
          .set({ found_source })
          .where("id", "=", user)
          .execute();
      await find(other);
      expect(await rows("both")).toEqual(done);
      // Marked in GCTP only: these finds don't count as official ones.
      await count("official");
      expect(await rows("open")).toEqual(toDo);
      await count("gctp");
      expect(await rows("open")).toEqual([]);
    });
  });

  it("lists the tours closest to the device's rough position, at most n per part (FR-D2.5)", async () => {
    const user = (
      await pg.db
        .insertInto("users")
        .values({ email: "dev-near@gctp.local", display_name: "Near" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const saver = new SavedToursService(
      new SavedToursRepository(pg.db),
      new CachesRepository(pg.db),
    );
    const at = (lng: number, lat: number): Tours.PlanResult => ({
      ...plan,
      parking: {
        ...plan.parking,
        point: { type: "Point", coordinates: [lng, lat] },
      },
    });
    // Saved oldest to newest: far, near, middle.
    const far = await saver.save(user, {
      name: "Far loop",
      plan: at(6.5, 52.5),
    });
    const near = await saver.save(user, {
      name: "Near loop",
      plan: at(5.91, 51.91),
    });
    const mid = await saver.save(user, {
      name: "Middle loop",
      plan: at(6.1, 52.1),
    });
    const tours = new DeviceToursService(
      new SavedToursRepository(pg.db),
      new FakeCourseService(true),
      new CachesRepository(pg.db),
    );
    const ids = async (opts: Parameters<typeof tours.list>[2]) =>
      (await tours.list(user, "open", opts)).t.map(([id]) => id);

    expect(await ids({})).toEqual([mid.id, near.id, far.id]);
    expect(await ids({ near: [51.9, 5.9] })).toEqual([near.id, mid.id, far.id]);
    expect(await ids({ near: [52.5, 6.5] })).toEqual([far.id, mid.id, near.id]);
    expect(await ids({ near: [51.9, 5.9], max: 2 })).toEqual([near.id, mid.id]);
    expect(await ids({ max: 1 })).toEqual([mid.id]);
  });

  it("keeps the list's tag until a tour is added, renamed, edited, walked or deleted (FR-D2.8)", async () => {
    const user = await makeUser(pg.db);
    const repository = new SavedToursRepository(pg.db);
    const saver = new SavedToursService(
      repository,
      new CachesRepository(pg.db),
    );
    const tours = new DeviceToursService(
      repository,
      new FakeCourseService(true),
      new CachesRepository(pg.db),
    );
    const tag = async (near?: [number, number]) =>
      (await tours.list(user, "both", { near })).tag;

    const first = await saver.save(user, { name: "First loop", plan });
    const second = await saver.save(user, { name: "Second loop", plan });
    const seen = [await tag()];
    expect(await tag()).toBe(seen[0]);
    expect(await tag([52.5, 6.5])).toBe(seen[0]);

    await saver.save(user, { name: "Third loop", plan });
    seen.push(await tag());
    await repository.rename(user, first.id, "Other loop");
    seen.push(await tag());

    // Another route of the same length from the same start: only `rev`, in
    // whole seconds, tells it apart, so the edit has to fall in a later one.
    const rowOf = async (id: string) =>
      (await tours.list(user)).t.find((r) => r[0] === id)!;
    const before = await rowOf(second.id);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await saver.update(user, second.id, {
      name: "Second loop",
      plan: {
        ...plan,
        polyline: {
          ...plan.polyline,
          coordinates: [...plan.polyline.coordinates].reverse(),
        },
      },
    });
    const after = await rowOf(second.id);
    expect(after[4]).toBeGreaterThan(before[4]);
    expect(after.with(4, before[4])).toEqual(before);
    seen.push(await tag());
    await pg.db
      .insertInto("activities")
      .values({
        owner_id: user,
        tour_id: first.id,
        started_at: new Date("2026-12-01T10:00:00Z"),
        ended_at: new Date("2026-12-01T12:00:00Z"),
        source: "gpx",
        points: JSON.stringify([]),
        geom: sql<string>`ST_GeogFromText('LINESTRING(5.9 51.9, 5.902 51.901)')`,
        stats: JSON.stringify({}),
      })
      .execute();
    seen.push(await tag());
    await repository.delete(user, second.id);
    seen.push(await tag());
    expect(new Set(seen).size).toBe(6);
  });

  it("builds a FIT course with one course point per cache, in tour order", async () => {
    const fake = new FakeCourseService(true);
    const tours = new DeviceToursService(
      new SavedToursRepository(pg.db),
      fake,
      new CachesRepository(pg.db),
    );
    expect((await tours.courseFit(ownerId, tourId)).toString()).toBe("FIT");
    const req = fake.requests[0]!;
    expect(req.coursePoints.map((c) => c.name)).toEqual(["GCDEV1", "GCDEV2"]);
    expect(req.coursePoints[0]!.distanceM).toBeLessThan(
      req.coursePoints[1]!.distanceM,
    );
    expect(req.points[0]).toEqual([5.9, 51.9, 0]);

    // Owner-scoped: someone else's tour id is simply not found.
    await expect(tours.courseFit(otherId, tourId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("answers 404 for FIT when no course service is configured", async () => {
    const tours = new DeviceToursService(
      new SavedToursRepository(pg.db),
      new FakeCourseService(false),
      new CachesRepository(pg.db),
    );
    await expect(tours.courseFit(ownerId, tourId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("lists where the tour's caches are, with the rev of the tour list (FR-D2.7)", async () => {
    const tours = new DeviceToursService(
      new SavedToursRepository(pg.db),
      new FakeCourseService(false),
      new CachesRepository(pg.db),
    );
    const row = (await tours.list(ownerId)).t.find(([id]) => id === tourId)!;
    expect(await tours.cachePlaces(ownerId, tourId)).toEqual({
      v: 1,
      r: row[4],
      c: [51.9005, 5.9, 51.901, 5.902],
    });
    await expect(tours.cachePlaces(otherId, tourId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("writes the tour's caches as a geocache GPX: current details, saved location, found state (FR-D2.6)", async () => {
    const [c1, c2] = plan.orderedCacheIds;
    await pg.db
      .updateTable("caches")
      .set({
        difficulty: 2.5,
        terrain: 1.5,
        size: "Micro",
        type: "Adventure Lab",
      })
      .where("id", "=", c2!)
      .execute();
    await pg.db
      .insertInto("cache_finds")
      .values({ cache_id: c1!, user_id: ownerId, source: "manual" })
      .execute();
    await pg.db
      .updateTable("caches")
      .set({ hint: "Onder de\nsteen" })
      .where("id", "=", c1!)
      .execute();
    const tours = new DeviceToursService(
      new SavedToursRepository(pg.db),
      new FakeCourseService(false),
      new CachesRepository(pg.db),
    );
    const parsed = Gpx.parseGpx(await tours.cachesGpx(ownerId, tourId, 0));
    expect(parsed.warnings).toEqual([]);
    expect(
      parsed.caches.map((c) => [
        c.code,
        c.type,
        c.difficulty,
        c.terrain,
        c.size,
      ]),
    ).toEqual([
      ["GCDEV1", "Traditional", null, null, "Not chosen"],
      // An Adventure Lab stage goes as a Virtual Cache (ADR-0059).
      ["GCDEV2", "Virtual", 2.5, 1.5, "Micro"],
    ]);
    expect(parsed.caches[1]!.location).toEqual([5.902, 51.901]);
    const xml = await tours.cachesGpx(ownerId, tourId, 0);
    expect(xml.match(/<sym>[^<]+<\/sym>/g)).toEqual([
      "<sym>Geocache Found</sym>",
      "<sym>Geocache</sym>",
    ]);

    // The hint in its own field, one line; none when the device asks h=0.
    expect(parsed.caches.map((c) => c.hint)).toEqual([
      "Onder de steen",
      undefined,
    ]);
    expect(await tours.cachesGpx(ownerId, tourId, 0, false)).not.toContain(
      "encoded_hints",
    );

    // Owner-scoped, and only the parts there are.
    await expect(tours.cachesGpx(otherId, tourId, 0)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(tours.cachesGpx(ownerId, tourId, 1)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("keeps a cache since removed from the user's data, from the tour's saved copy (FR-D2.6)", async () => {
    const user = await makeUser(pg.db);
    const gone = Number(
      (
        await pg.db
          .insertInto("caches")
          .values({
            owner_id: user,
            source: "gpx",
            source_id: "GCDEVGONE",
            code: "GCDEVGONE",
            type: "Multi",
            name: "Removed later",
            difficulty: 3,
            location: sql<string>`ST_SetSRID(ST_MakePoint(5.95, 51.95), 4326)::geography`,
            raw: { test: true },
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id,
    );
    const saved = await new SavedToursService(
      new SavedToursRepository(pg.db),
      new CachesRepository(pg.db),
    ).save(user, {
      name: "Tour with a removed cache",
      plan: { ...plan, orderedCacheIds: [gone] },
    });
    await pg.db.deleteFrom("caches").where("id", "=", gone).execute();
    const tours = new DeviceToursService(
      new SavedToursRepository(pg.db),
      new FakeCourseService(false),
      new CachesRepository(pg.db),
    );
    const [c] = Gpx.parseGpx(await tours.cachesGpx(user, saved.id, 0)).caches;
    expect([c!.code, c!.type, c!.name, c!.difficulty]).toEqual([
      "GCDEVGONE",
      "Multi",
      "Removed later",
      null,
    ]);
    expect(c!.location).toEqual([5.95, 51.95]);
  });
});
