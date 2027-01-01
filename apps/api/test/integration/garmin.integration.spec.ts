// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Automatic walk import from Garmin Connect (FR-A6, ADR-0052) against real
// PostGIS, with a fake Garmin sync service over HTTP: the key only passes
// through, a walk handed over lands in the matching tour (or an ad hoc one,
// or nowhere), never twice, only with the walks consent; withdrawing the
// consent or deleting the account makes GCTP forget the user at the service;
// the daily reconciliation catches leftovers. Synthetic tracks only.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
  type ExecutionContext,
  UnauthorizedException,
} from "@nestjs/common";
import { Privacy, type Garmin, type Tours } from "@gctp/shared";
import type { Queue } from "bullmq";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ActivitiesRepository } from "../../src/activities/activities.repository.js";
import { ActivitiesService } from "../../src/activities/activities.service.js";
import { PasswordService } from "../../src/auth/password.service.js";
import type { ResetNoticeService } from "../../src/auth/reset-notice.service.js";
import type { SessionService } from "../../src/auth/session.service.js";
import { UsersRepository } from "../../src/auth/users.repository.js";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { HttpGarminSync } from "../../src/garmin/garmin-sync.client.js";
import { GarminSyncGuard } from "../../src/garmin/garmin-sync.guard.js";
import {
  FOLLOW_UP_WAITS_MS,
  GarminService,
  JOB_FOLLOW_UP,
  JOB_FORGET,
} from "../../src/garmin/garmin.service.js";
import type { GpxStorageService } from "../../src/gpx/gpx-storage.service.js";
import { gpxReader } from "./integration-helpers.js";
import { PlacesRepository } from "../../src/osm/places.repository.js";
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

const TOKEN = "s".repeat(40);
const KEY = "a-personal-api-key-0123456789";
const O: [number, number] = [5.2, 52.1];
const at = (e: number, n = 0): [number, number] => [
  O[0] + e / (111_320 * Math.cos((O[1] * Math.PI) / 180)),
  O[1] + n / 110_574,
];

/**
 * 1 Hz fixes: 1.5 km at 1.25 m/s, searching `stopS` (5 min) at 400 m. East
 * along `offsetN`, or where `place` puts each distance walked.
 */
function walkFixes(
  offsetN = 0,
  stopS = 300,
  place = (m: number) => at(m, offsetN),
): [number, number, number][] {
  const start = Date.UTC(2030, 5, 1, 9);
  const out: [number, number, number][] = [];
  let t = 0;
  for (let e = 0; e <= 1500; e += 1.25) {
    const pause = Math.abs(e - 400) < 0.6 ? stopS : 0;
    for (let s = 0; s <= pause; s += 1) {
      const [lng, lat] = place(e);
      out.push([start + (t + s) * 1000, lng, lat]);
    }
    t += pause + 1;
  }
  return out;
}

/** The sync service's side of the contract, in memory. */
class FakeSync {
  keys = new Map<string, string>();
  holders: string[] = [];
  deleted: string[] = [];
  syncCalls: string[] = [];
  /** Walks the next syncs import, in turn (then 0). */
  imports: number[] = [];
  /** The next sync fails as if Garmin were down. */
  down = false;
  private server: Server | null = null;

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const send = (status: number, body?: unknown) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(body === undefined ? "" : JSON.stringify(body));
        };
        if (req.headers.authorization !== `Bearer ${TOKEN}`)
          return send(401, { code: "unauthorized" });
        const parts = (req.url ?? "").split("/").filter(Boolean);
        const status = (id: string): Garmin.SyncStatus => ({
          connected: this.keys.has(id),
          expiresAt: this.keys.has(id) ? "2031-01-01T00:00:00.000Z" : null,
          expired: false,
          problem: null,
          lastSyncAt: null,
          importedWalks: 0,
        });
        if (parts.length === 1 && req.method === "GET")
          return send(200, { userIds: this.holders });
        const id = parts[1]!;
        if (parts.length === 2 && req.method === "PUT") {
          const body = JSON.parse(Buffer.concat(chunks).toString()) as {
            key: string;
          };
          if (body.key !== KEY) return send(422, { code: "key_rejected" });
          this.keys.set(id, body.key);
          return send(200, status(id));
        }
        if (parts.length === 2 && req.method === "GET")
          return send(200, status(id));
        if (parts.length === 2 && req.method === "DELETE") {
          this.deleted.push(id);
          this.keys.delete(id);
          return send(204);
        }
        if (parts[2] === "sync") {
          this.syncCalls.push(id);
          if (!this.keys.has(id)) return send(404, { code: "not_connected" });
          if (this.down) {
            this.down = false;
            return send(502, { code: "garmin_unavailable" });
          }
          const imported = this.imports.shift() ?? 0;
          return send(200, { imported, ignored: 0, problem: null });
        }
        if (parts[2] === "export")
          return send(200, {
            status: status(id),
            seen: [
              {
                garminId: "1",
                imported: true,
                seenAt: "2030-06-01T12:00:00.000Z",
              },
            ],
          });
        return send(404, { code: "not_found" });
      });
    });
    await new Promise<void>((ok) => this.server!.listen(0, "127.0.0.1", ok));
    return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((ok) =>
      this.server ? this.server.close(() => ok()) : ok(),
    );
  }
}

describe("Garmin walk sync (ADR-0052, PostGIS via Testcontainers)", () => {
  let pg: PostgresFixture;
  let privacy: PrivacyService;
  let tours: SavedToursService;
  let users: UsersRepository;
  let garmin: GarminService;
  let off: GarminService;
  const fake = new FakeSync();
  const jobs: { name: string; data: unknown; opts?: { delay?: number } }[] = [];
  const queue = {
    add: async (name: string, data: unknown, opts?: { delay?: number }) => {
      jobs.push(opts ? { name, data, opts } : { name, data });
    },
    upsertJobScheduler: async () => undefined,
  } as unknown as Queue;

  let activities: ActivitiesService;
  // Stands in for the Valkey-backed cooldown (SET NX PX): one sync per user.
  const cooled = new Set<string>();
  const cooldown = {
    take: async (userId: string) =>
      cooled.has(userId) ? false : (cooled.add(userId), true),
  };

  async function user(email: string, consent = true): Promise<string> {
    const u = await users.create({
      email,
      displayName: email,
      passwordHash: null,
    });
    if (consent) await privacy.grant(u!.id, "walks");
    return u!.id;
  }

  async function cache(owner: string, code: string, e: number, n = 0) {
    const [lng, lat] = at(e, n);
    const row = await pg.db
      .insertInto("caches")
      .values({
        owner_id: owner,
        source: "gpx",
        source_id: `${code}-${owner.slice(0, 6)}`,
        code,
        type: "Traditional",
        name: `Cache ${code}`,
        location: sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`,
        raw: {},
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return Number(row.id);
  }

  async function tour(
    owner: string,
    line: [number, number][],
    name = "Planned",
  ) {
    const plan: Tours.PlanResult = {
      orderedCacheIds: [],
      droppedCacheIds: [],
      droppedCaches: [],
      polyline: { type: "LineString", coordinates: line },
      totals: { meters: 1500, seconds: 1200, visitMinutes: 0 },
      parking: {
        type: "user",
        point: { type: "Point", coordinates: line[0]! },
        reason: "test",
        fallback: false,
      },
      scoreBreakdown: {},
      legs: [],
    };
    return (await tours.save(owner, { name, plan })).id;
  }

  const walksOf = (owner: string) =>
    pg.db
      .selectFrom("activities")
      .select(["tour_id", "source", "external_id"])
      .where("owner_id", "=", owner)
      .execute();

  beforeAll(async () => {
    pg = await startPostgres();
    users = new UsersRepository(pg.db);
    const registry = new ConsentPurgeRegistry();
    privacy = new PrivacyService(
      new PrivacyRepository(pg.db),
      registry,
      users,
      new PasswordService(),
      { destroyAllForUser: async () => 0 } as unknown as SessionService,
      { forget: async () => undefined } as unknown as ResetNoticeService,
      { delete: async () => undefined } as unknown as GpxStorageService,
      {
        controller: null,
        contact: null,
        hosting: null,
        logRetentionDays: 30,
        backupRetentionDays: 90,
        adventureLabsHost: null,
        googleSignIn: false,
        garminSync: false,
      },
    );
    tours = new SavedToursService(
      new SavedToursRepository(pg.db),
      new CachesRepository(pg.db),
    );
    activities = new ActivitiesService(
      new ActivitiesRepository(pg.db),
      new SavedToursRepository(pg.db),
      new PlacesRepository(pg.db),
      privacy,
      registry,
      gpxReader,
    );
    activities.onModuleInit();
    const url = await fake.start();
    garmin = new GarminService(
      new HttpGarminSync(url, TOKEN),
      activities,
      users,
      privacy,
      registry,
      queue,
      cooldown,
    );
    await garmin.onModuleInit();
    off = new GarminService(
      new HttpGarminSync(null, null),
      activities,
      users,
      privacy,
      new ConsentPurgeRegistry(),
      queue,
      cooldown,
    );
  }, 120_000);

  afterAll(async () => {
    await fake.stop();
    await stopPostgres(pg);
  });

  beforeEach(() => {
    jobs.length = 0;
  });

  it("is off, and says so, without a sync service", async () => {
    const me = await user("garmin-off@gctp.local");
    expect(await off.connection(me)).toMatchObject({
      available: false,
      connected: false,
    });
    await expect(
      off.connect(me, { key: KEY, lifetimeDays: 90 }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it("passes a key through to the sync service only with the walks consent", async () => {
    const me = await user("garmin-connect@gctp.local", false);
    await expect(
      garmin.connect(me, { key: KEY, lifetimeDays: 90 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(fake.keys.has(me)).toBe(false);

    await privacy.grant(me, "walks");
    await expect(
      garmin.connect(me, { key: "wrong-key-0123456789", lifetimeDays: 90 }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    const conn = await garmin.connect(me, { key: KEY, lifetimeDays: 90 });
    expect(conn).toMatchObject({ available: true, connected: true });
    expect(fake.keys.get(me)).toBe(KEY);
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.syncCalls).toContain(me); // first sync started at once

    // GCTP keeps nothing of the key.
    const dump = JSON.stringify(await privacy.exportData(me));
    expect(dump).not.toContain(KEY);
  });

  it("stores a handed-over walk in the tour it follows, once", async () => {
    const me = await user("garmin-match@gctp.local");
    const planned = await tour(me, [at(0), at(1500)]);
    await cache(me, "GCMATCH", 400, 5);
    const walk = {
      userId: me,
      garminId: "1001",
      name: "Morning hike",
      fixes: walkFixes(),
    };
    expect(await garmin.importPushed(walk)).toEqual({
      result: "imported",
      replaced: [],
    });
    expect(await walksOf(me)).toEqual([
      { tour_id: planned, source: "garmin", external_id: "1001" },
    ]);
    expect(await garmin.importPushed(walk)).toEqual({
      result: "ignored",
      replaced: [],
    });
    expect(await walksOf(me)).toHaveLength(1);
  });

  // Seen on UAT (2026-12-14): one outing showed as "walked 3×". Garmin also
  // holds a few-second stub recorded at the end, a second recording of the
  // same outing (another device), the same walk uploaded earlier as a GPX, and
  // an unrelated recording along a tour without any cache visit.
  describe("one walk per outing", () => {
    async function walked(email: string) {
      const me = await user(email);
      const planned = await tour(me, [at(0), at(1500)]);
      await cache(me, `GC${email.slice(7, 12).toUpperCase()}`, 400, 5);
      const walk = walkFixes();
      const push = (garminId: string, fixes: [number, number, number][]) =>
        garmin.importPushed({ userId: me, garminId, name: null, fixes });
      expect(await push("3001", walk)).toEqual({
        result: "imported",
        replaced: [],
      });
      const only = [
        { tour_id: planned, source: "garmin", external_id: "3001" },
      ];
      return { me, walk, push, only };
    }

    // The owner's two devices record most outings (2026-12-14): a GC-named
    // walk is the one they mean, else the watch's (it records heart rate),
    // else the longer one — whichever Garmin hands over first.
    describe("keeps the best recording of an outing", () => {
      async function outing(email: string) {
        const me = await user(email);
        const planned = await tour(me, [at(0), at(1500)]);
        await cache(me, `GC${email.slice(7, 12).toUpperCase()}`, 400, 5);
        const walk = walkFixes();
        // The handheld: started a little earlier, no heart rate.
        const handheld = walk.map(([t, lng, lat]): [number, number, number] => [
          t - 120_000,
          lng + 1e-5,
          lat,
        ]);
        const push = (
          garminId: string,
          name: string | null,
          fixes: [number, number, number][],
          heartRate: boolean,
        ) =>
          garmin.importPushed({ userId: me, garminId, name, fixes, heartRate });
        const stored = async () =>
          (await walksOf(me)).map((w) => [w.tour_id, w.external_id]);
        return { me, planned, walk, handheld, push, stored };
      }

      it("prefers a walk named GC…", async () => {
        const { planned, walk, handheld, push, stored } = await outing(
          "garmin-gcname@gctp.local",
        );
        expect(await push("3101", "Village Hiking", handheld, false)).toEqual({
          result: "imported",
          replaced: [],
        });
        expect(await push("3102", "GC Heath loop", walk, true)).toEqual({
          result: "imported",
          replaced: ["3101"],
        });
        expect(await stored()).toEqual([[planned, "3102"]]);
        // A later, longer handheld copy doesn't win it back.
        expect(await push("3103", "Village Hiking", handheld, false)).toEqual({
          result: "ignored",
          replaced: [],
        });
        expect(await stored()).toEqual([[planned, "3102"]]);
      });

      // Seen on UAT (2026-12-14): "GC Heath loop" replaced the
      // handheld's walk but stayed in the ad hoc tour named after it.
      it("rebuilds an ad hoc tour from the better recording", async () => {
        const me = await user("garmin-rebuild@gctp.local");
        await cache(me, "GCREBLD", 400, 5);
        const walk = walkFixes();
        const handheld = walk.map(([t, lng, lat]): [number, number, number] => [
          t - 120_000,
          lng + 1e-5,
          lat,
        ]);
        const push = (
          garminId: string,
          name: string,
          fixes: [number, number, number][],
          heartRate: boolean,
        ) =>
          garmin.importPushed({ userId: me, garminId, name, fixes, heartRate });
        await push("3151", "Village Hiking", handheld, false);
        expect(await push("3152", "GC Heath loop", walk, true)).toEqual({
          result: "imported",
          replaced: ["3151"],
        });
        const saved = await tours.list(me);
        expect(saved).toHaveLength(1);
        expect(saved[0]!.origin).toBe("adhoc");
        expect(saved[0]!.name).toMatch(/^GC Heath loop/);
        expect((await walksOf(me)).map((w) => w.external_id)).toEqual(["3152"]);
      });

      it("joins an ad hoc tour only on the same day, remade as one outing", async () => {
        const me = await user("garmin-sameday@gctp.local");
        const a = await cache(me, "GCDAY1", 400, 5);
        const b = await cache(me, "GCDAY2", 2400, 5);
        const day = 86_400_000;
        const first = walkFixes();
        // Stopped at 1 500 m, started again 15 minutes later on to 3 000 m.
        const restart = first[first.length - 1]![0] + 15 * 60_000;
        const second = walkFixes().map(
          ([t, , lat], i, all): [number, number, number] => {
            const [lng] = at(1500 + (1500 * i) / (all.length - 1), 0);
            return [restart + (t - all[0]![0]), lng, lat];
          },
        );
        const push = (
          garminId: string,
          name: string,
          fixes: [number, number, number][],
        ) =>
          garmin.importPushed({
            userId: me,
            garminId,
            name,
            fixes,
            heartRate: true,
          });
        const tourRows = () =>
          pg.db
            .selectFrom("tours")
            .select(["id", "name", "cache_ids"])
            .where("owner_id", "=", me)
            .orderBy("created_at")
            .execute();

        await push("3301", "GC Day out", first);
        const [made] = await tourRows();
        expect(await push("3302", "Hiking", second)).toEqual({
          result: "imported",
          replaced: [],
        });
        const [outing] = await tourRows();
        expect(outing!.id).toBe(made!.id);
        expect(outing!.name).toMatch(/^GC Day out · 2030-06-01/);
        expect(outing!.cache_ids.map(Number)).toEqual([a, b]);
        const [listed] = await tours.list(me);
        expect([listed!.walkCount, listed!.walkedDays]).toEqual([2, 1]);

        // The same loop a day later is another outing.
        await push(
          "3303",
          "GC Day out again",
          first.map(([t, lng, lat]) => [t + day, lng, lat]),
        );
        const all = await tourRows();
        expect(all).toHaveLength(2);
        expect(all[1]!.name).toMatch(/^GC Day out again · 2030-06-02/);
        // Each tour's latest outing, its recordings together; no sync yet.
        const outings = await activities.outings(me);
        const pending = { found: 0, dnf: 0, skipped: 0 };
        expect(outings.find((o) => o.tourId === made!.id)).toEqual({
          tourId: made!.id,
          day: "2030-06-01",
          caches: 2,
          pending: 2,
          ...pending,
        });
        expect(outings.find((o) => o.tourId === all[1]!.id)).toMatchObject({
          day: "2030-06-02",
          caches: 1,
          pending: 1,
        });
        expect((await walksOf(me)).map((w) => w.tour_id).sort()).toEqual(
          [made!.id, made!.id, all[1]!.id].sort(),
        );
      });

      it("imports a ride and keeps it apart as cycled", async () => {
        const me = await user("garmin-ride@gctp.local");
        await cache(me, "GCRIDE", 400, 5);
        expect(
          await garmin.importPushed({
            userId: me,
            garminId: "3401",
            name: null,
            heartRate: true,
            sport: "cycling",
            fixes: walkFixes(),
          }),
        ).toEqual({ result: "imported", replaced: [] });
        const [tour] = await tours.list(me);
        expect(tour!.name).toMatch(/^Ride( in .+)? · 2030-06-01$/);
        const [ride] = await activities.listForTour(me, tour!.id);
        expect(ride!.sport).toBe("cycling");
      });

      it("prefers the watch (heart rate) over the handheld, even when shorter", async () => {
        const { planned, walk, handheld, push, stored } = await outing(
          "garmin-wrist@gctp.local",
        );
        expect(await push("3201", "Riverside Hiking", handheld, false)).toEqual(
          { result: "imported", replaced: [] },
        );
        const shorter = walk.slice(0, walk.length - 60);
        expect(await push("3202", "Riverside Hike", shorter, true)).toEqual({
          result: "imported",
          replaced: ["3201"],
        });
        expect(await stored()).toEqual([[planned, "3202"]]);
      });

      // A better recording went to the replaced one's tour without a look at
      // its route, also when that tour was kilometres away (2026-12-26).
      describe("chooses the tour from the better recording's route", () => {
        const A: [number, number][] = [at(0), at(1500)];
        const B: [number, number][] = [at(0, 5000), at(1500, 5000)];

        /** A cache to search on route A and one on route B; no tours yet. */
        async function devices(email: string) {
          const me = await user(email);
          await cache(me, "GCROUTA", 400, 5);
          await cache(me, "GCROUTB", 400, 5005);
          const push = (
            garminId: string,
            fixes: [number, number, number][],
            heartRate: boolean,
            name: string | null = null,
          ) =>
            garmin.importPushed({
              userId: me,
              garminId,
              name,
              fixes,
              heartRate,
            });
          /** Every tour with its walks: `[tour, [walk, …]]`. */
          const landed = async () => {
            const walks = await walksOf(me);
            return (await tours.list(me))
              .map((t) => [
                t.origin === "adhoc" ? "ad hoc" : t.name,
                walks
                  .filter((w) => w.tour_id === t.id)
                  .map((w) => w.external_id)
                  .sort(),
              ])
              .sort();
          };
          return { me, push, landed };
        }

        it("joins the planned tour it follows, not the replaced one's", async () => {
          const { me, push, landed } = await devices("garmin-route@gctp.local");
          await tour(me, A, "Tour A");
          await tour(me, B, "Tour B");
          await push("3211", walkFixes(), false);
          expect(await landed()).toEqual([
            ["Tour A", ["3211"]],
            ["Tour B", []],
          ]);

          expect(await push("3212", walkFixes(5000), true)).toEqual({
            result: "imported",
            replaced: ["3211"],
          });
          expect(await landed()).toEqual([
            ["Tour A", []],
            ["Tour B", ["3212"]],
          ]);
        });

        // North from route A at 400 m: about 50 m of 1 500 m is near it.
        const north = () => walkFixes(0, 300, (m) => at(400, m));

        it("stays in the replaced one's tour when it only touches that route", async () => {
          const { me, push, landed } = await devices("garmin-touch@gctp.local");
          await cache(me, "GCNORTH", 400, 400);
          await tour(me, A, "Tour A");
          await push("3221", walkFixes(), false);

          expect(await push("3222", north(), true)).toEqual({
            result: "imported",
            replaced: ["3221"],
          });
          expect(await landed()).toEqual([["Tour A", ["3222"]]]);
        });

        it("takes the most touched tour when it replaces several recordings", async () => {
          const { me, push, landed } = await devices("garmin-most@gctp.local");
          await cache(me, "GCNORTH", 400, 400);
          await cache(me, "GCROUTC", 400, 1405);
          await tour(me, A, "Tour A");
          // The walk north crosses it, so more of the walk is near it.
          await tour(me, [at(0, 1400), at(1500, 1400)], "Tour C");
          const half = (offsetN: number, laterS: number) =>
            walkFixes(offsetN)
              .slice(0, 700)
              .map(([t, lng, lat]): [number, number, number] => [
                t + laterS * 1000,
                lng,
                lat,
              ]);
          await push("3231", half(0, 0), false);
          await push("3232", half(1400, 750), false);
          expect(await landed()).toEqual([
            ["Tour A", ["3231"]],
            ["Tour C", ["3232"]],
          ]);

          expect(await push("3233", north(), true)).toEqual({
            result: "imported",
            replaced: ["3231", "3232"],
          });
          expect(await landed()).toEqual([
            ["Tour A", []],
            ["Tour C", ["3233"]],
          ]);
        });

        it("joins the same day's ad hoc tour it touches, remade from both walks", async () => {
          const { me, push, landed } = await devices("garmin-again@gctp.local");
          const northCache = await cache(me, "GCNORTH", 400, 400);
          await tour(me, B, "Tour B");
          // Two hours earlier, so no recording of the same outing.
          const earlier = walkFixes().map(
            ([t, lng, lat]): [number, number, number] => [
              t - 2 * 3_600_000,
              lng,
              lat,
            ],
          );
          await push("3271", earlier, true);
          await push("3272", walkFixes(5000), false);
          expect(await landed()).toEqual([
            ["Tour B", ["3272"]],
            ["ad hoc", ["3271"]],
          ]);
          const adhocCaches = async () =>
            (
              await pg.db
                .selectFrom("tours")
                .select("cache_ids")
                .where("owner_id", "=", me)
                .where("origin", "=", "adhoc")
                .executeTakeFirstOrThrow()
            ).cache_ids.map(Number);
          const before = await adhocCaches();
          expect(before).toHaveLength(1);

          expect(await push("3273", north(), true)).toEqual({
            result: "imported",
            replaced: ["3272"],
          });
          expect(await landed()).toEqual([
            ["Tour B", []],
            ["ad hoc", ["3271", "3273"]],
          ]);
          expect(await adhocCaches()).toEqual([...before, northCache]);
        });

        it("gets an ad hoc tour of its own when no tour's route is near", async () => {
          const { me, push, landed } = await devices("garmin-none@gctp.local");
          await tour(me, A, "Tour A");
          await push("3241", walkFixes(), false);

          expect(await push("3242", walkFixes(5000), true)).toEqual({
            result: "imported",
            replaced: ["3241"],
          });
          expect(await landed()).toEqual([
            ["Tour A", []],
            ["ad hoc", ["3242"]],
          ]);
        });

        it("is ignored when no tour's route is near and it searched nowhere", async () => {
          const { me, push, landed } = await devices("garmin-nosea@gctp.local");
          await tour(me, A, "Tour A");
          await push("3251", walkFixes(), false);

          expect(await push("3252", walkFixes(5000, 0), true)).toEqual({
            result: "ignored",
            replaced: [],
          });
          expect(await landed()).toEqual([["Tour A", ["3251"]]]);
        });

        // Else the ad hoc tour, made from the replaced recording, would stay
        // behind without a walk.
        it("remakes the replaced one's ad hoc tour, also when a planned tour fits", async () => {
          const { me, push, landed } = await devices("garmin-keepa@gctp.local");
          await push("3261", walkFixes(), false, "Hillside Hiking");
          const [made] = await tours.list(me);
          await tour(me, A, "Tour A");

          expect(
            await push("3262", walkFixes(), true, "GC Hillside loop"),
          ).toEqual({ result: "imported", replaced: ["3261"] });
          expect(await landed()).toEqual([
            ["Tour A", []],
            ["ad hoc", ["3262"]],
          ]);
          const adhoc = (await tours.list(me)).find((t) => t.id === made!.id);
          expect(adhoc!.name).toMatch(/^GC Hillside loop/);
        });
      });

      it("else keeps the longer recording", async () => {
        const { planned, walk, push, stored } = await outing(
          "garmin-longr@gctp.local",
        );
        const shorter = walk.slice(0, walk.length - 300);
        expect(await push("3301", null, shorter, false)).toEqual({
          result: "imported",
          replaced: [],
        });
        expect(await push("3302", null, walk, false)).toEqual({
          result: "imported",
          replaced: ["3301"],
        });
        expect(await stored()).toEqual([[planned, "3302"]]);
      });
    });

    // Seen on UAT after reaching 90 days back (2026-12-14): everyday walks
    // near home pause ~45 s at caches found long ago; one became an ad hoc
    // tour "walked 5×". Revisiting old finds is no geocaching walk.
    it("ignores a walk that only visited caches found before it", async () => {
      const me = await user("garmin-oldfinds@gctp.local");
      const found = await cache(me, "GCOLDFD", 400, 5);
      await pg.db
        .insertInto("cache_finds")
        .values({
          cache_id: found,
          user_id: me,
          source: "gpx",
          found_at: new Date("2029-01-01T12:00:00Z"),
        })
        .execute();
      expect(
        await garmin.importPushed({
          userId: me,
          garminId: "3501",
          name: "Riverside Walk",
          heartRate: true,
          fixes: walkFixes(),
        }),
      ).toEqual({ result: "ignored", replaced: [] });
      expect(await walksOf(me)).toEqual([]);
      expect(await tours.list(me)).toEqual([]);
    });

    it("ignores a few-second stub recorded at the end", async () => {
      const { me, walk, push, only } = await walked("garmin-stubs@gctp.local");
      const end = walk[walk.length - 1]!;
      const stub: [number, number, number][] = [
        [end[0] + 2_000, end[1], end[2]],
        [end[0] + 5_000, end[1], end[2]],
      ];
      expect(await push("3002", stub)).toEqual({
        result: "ignored",
        replaced: [],
      });
      expect(await walksOf(me)).toEqual(only);
    });

    it("ignores a second recording of the same outing", async () => {
      const { me, walk, push, only } = await walked("garmin-twice@gctp.local");
      // Another device: starts later, ends together.
      const second = walk
        .filter((_, i) => i >= 600)
        .map(([t, lng, lat]): [number, number, number] => [t, lng + 1e-5, lat]);
      expect(await push("3003", second)).toEqual({
        result: "ignored",
        replaced: [],
      });
      expect(await walksOf(me)).toEqual(only);
    });

    it("ignores a walk along a tour that visited no cache", async () => {
      const { me, walk, push, only } = await walked("garmin-passb@gctp.local");
      // Another day, 40 m beside the tour (it matches), 45 m from the cache.
      const day2 = walk[0]![0] + 86_400_000;
      const passBy: [number, number, number][] = [];
      for (let e = 0; e <= 1500; e += 5) {
        const [lng, lat] = at(e, -40);
        passBy.push([day2 + e * 1000, lng, lat]);
      }
      expect(await push("3004", passBy)).toEqual({
        result: "ignored",
        replaced: [],
      });
      expect(await walksOf(me)).toEqual(only);
    });
  });

  it("does not import a walk already uploaded as a GPX", async () => {
    const me = await user("garmin-gpx-first@gctp.local");
    const planned = await tour(me, [at(0), at(1500)]);
    await cache(me, "GCGPXFS", 400, 5);
    const walk = walkFixes();
    const gpx = `<?xml version="1.0"?><gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${walk
      .map(
        ([t, lng, lat]) =>
          `<trkpt lat="${lat}" lon="${lng}"><time>${new Date(t).toISOString()}</time></trkpt>`,
      )
      .join("")}</trkseg></trk></gpx>`;
    await activities.create(me, gpx, "gpx", { tourId: planned, outcomes: [] });

    expect(
      await garmin.importPushed({
        userId: me,
        garminId: "4001",
        name: null,
        fixes: walk,
      }),
    ).toEqual({ result: "ignored", replaced: [] });
    expect(await walksOf(me)).toEqual([
      { tour_id: planned, source: "gpx", external_id: null },
    ]);
  });

  it("makes an ad hoc tour for a walk that visited a cache, and ignores one that didn't", async () => {
    const me = await user("garmin-adhoc@gctp.local");
    expect(
      await garmin.importPushed({
        userId: me,
        garminId: "2001",
        name: null,
        fixes: walkFixes(),
      }),
    ).toEqual({ result: "ignored", replaced: [] });
    expect(await walksOf(me)).toHaveLength(0);

    await cache(me, "GCGARM1", 400, 5);
    expect(
      await garmin.importPushed({
        userId: me,
        garminId: "2002",
        name: null,
        fixes: walkFixes(),
      }),
    ).toEqual({ result: "imported", replaced: [] });
    const saved = await tours.list(me);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.origin).toBe("adhoc");
  });

  // Owner, 2026-12-14: a walk that only waited ~a minute near a cache it
  // didn't find is no geocaching walk worth a tour of its own.
  it("makes an ad hoc tour only for a walk with a real search or a find", async () => {
    const me = await user("garmin-search@gctp.local");
    const target = await cache(me, "GCSEARC", 400, 5);
    const push = (garminId: string, fixes: [number, number, number][]) =>
      garmin.importPushed({ userId: me, garminId, name: null, fixes });

    // Walked past without stopping (about a minute within 40 m), found nothing.
    expect(await push("3601", walkFixes(0, 0))).toEqual({
      result: "ignored",
      replaced: [],
    });
    expect(await walksOf(me)).toEqual([]);

    // The same walk-through, but the cache was found (marked during the walk).
    const day2 = (f: [number, number, number][]) =>
      f.map(([t, lng, lat]): [number, number, number] => [
        t + 86_400_000,
        lng,
        lat,
      ]);
    const fixes = day2(walkFixes(0, 0));
    await pg.db
      .insertInto("cache_finds")
      .values({
        cache_id: target,
        user_id: me,
        source: "manual",
        found_at: new Date(fixes[600]![0]),
      })
      .execute();
    expect(await push("3602", fixes)).toEqual({
      result: "imported",
      replaced: [],
    });
    expect(await walksOf(me)).toHaveLength(1);
  });

  // Owner, 2026-12-14: deleting a walk that wasn't geocaching — or its tour —
  // must stick, also when Garmin hands it over again.
  it("doesn't import a Garmin walk again after the user deleted it or its tour", async () => {
    const me = await user("garmin-dismiss@gctp.local");
    await cache(me, "GCDISMS", 400, 5);
    const push = (garminId: string, offsetDays: number) =>
      garmin.importPushed({
        userId: me,
        garminId,
        name: null,
        fixes: walkFixes().map(([t, lng, lat]): [number, number, number] => [
          t + offsetDays * 86_400_000,
          lng,
          lat,
        ]),
      });

    expect(await push("3701", 0)).toEqual({ result: "imported", replaced: [] });
    const [walk] = await pg.db
      .selectFrom("activities")
      .select(["id", "tour_id"])
      .where("owner_id", "=", me)
      .execute();
    await activities.delete(me, walk!.id);
    expect(await push("3701", 0)).toEqual({ result: "ignored", replaced: [] });

    expect(await push("3702", 1)).toEqual({ result: "imported", replaced: [] });
    const [second] = await pg.db
      .selectFrom("activities")
      .select("tour_id")
      .where("owner_id", "=", me)
      .execute();
    await tours.delete(me, second!.tour_id);
    expect(await walksOf(me)).toEqual([]);
    expect(await push("3702", 1)).toEqual({ result: "ignored", replaced: [] });

    // Kept as personal data: exported, and gone with the walks consent.
    const data = (await privacy.exportData(me)) as {
      tables: Record<string, { external_id: string }[]>;
    };
    expect(
      data.tables.dismissed_walks?.map((r) => r.external_id).sort(),
    ).toEqual(["3701", "3702"]);
    await privacy.withdraw(me, "walks");
    expect(
      await pg.db
        .selectFrom("dismissed_walks")
        .select("external_id")
        .where("owner_id", "=", me)
        .execute(),
    ).toEqual([]);
  });

  it("refuses walks for unknown users or without the walks consent", async () => {
    await expect(
      garmin.importPushed({
        userId: "00000000-0000-4000-8000-000000000000",
        garminId: "3001",
        name: null,
        fixes: walkFixes(),
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    const me = await user("garmin-noconsent@gctp.local", false);
    await expect(
      garmin.importPushed({
        userId: me,
        garminId: "3002",
        name: null,
        fixes: walkFixes(),
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("forgets the user at the service when the consent is withdrawn or the account deleted", async () => {
    const me = await user("garmin-withdraw@gctp.local");
    await garmin.importPushed({
      userId: me,
      garminId: "4001",
      name: null,
      fixes: walkFixes(),
    });
    await privacy.withdraw(me, "walks");
    expect(jobs).toEqual([{ name: JOB_FORGET, data: { userId: me } }]);
    expect(await walksOf(me)).toHaveLength(0);

    jobs.length = 0;
    const gone = await user("garmin-delete@gctp.local");
    await privacy.deleteAccount(gone, { email: "garmin-delete@gctp.local" });
    expect(jobs).toEqual([{ name: JOB_FORGET, data: { userId: gone } }]);

    await garmin.forget(gone);
    expect(fake.deleted).toContain(gone);
  });

  it("reconciles: forgets holders that are gone or without consent", async () => {
    const keep = await user("garmin-keep@gctp.local");
    const noConsent = await user("garmin-revoked@gctp.local", false);
    const deleted = "11111111-1111-4111-8111-111111111111";
    fake.holders = [keep, noConsent, deleted];
    fake.deleted = [];
    expect(await garmin.reconcile()).toBe(2);
    expect(fake.deleted.sort()).toEqual([noConsent, deleted].sort());
  });

  it("includes what the sync service keeps in the data export", async () => {
    const me = await user("garmin-export@gctp.local");
    await garmin.connect(me, { key: KEY, lifetimeDays: 30 });
    const data = (await privacy.exportData(me)) as {
      services?: { garminSync?: Garmin.SyncExport };
    };
    expect(data.services?.garminSync?.status.connected).toBe(true);
    expect(data.services?.garminSync?.seen).toHaveLength(1);
    expect(Privacy.PRIVACY_VERSION).toBeTruthy();
  });

  describe("sync from a paired watch (FR-D3)", () => {
    const delays = () =>
      jobs.filter((j) => j.name === JOB_FOLLOW_UP).map((j) => j.opts?.delay);

    /** Connect, and let the connect's own first sync finish before scripting. */
    async function connected(email: string): Promise<string> {
      const me = await user(email);
      await garmin.connect(me, { key: KEY, lifetimeDays: 90 });
      for (let i = 0; i < 100 && !fake.syncCalls.includes(me); i++)
        await new Promise((ok) => setTimeout(ok, 10));
      await new Promise((ok) => setTimeout(ok, 50));
      jobs.length = 0;
      return me;
    }

    it("says when Garmin isn't connected, or the import is off", async () => {
      const me = await user("watch-unconnected@gctp.local");
      expect(await garmin.syncFromDevice(me, true)).toEqual({
        s: "not_connected",
        n: 0,
        l: 0,
      });
      expect(await off.syncFromDevice(me, false)).toEqual({
        s: "unavailable",
        n: 0,
        l: 0,
      });
      expect(delays()).toEqual([]);
    });

    it("Sync now: imports at once, no follow-ups", async () => {
      const me = await connected("watch-sync-now@gctp.local");
      fake.imports = [2];
      expect(await garmin.syncFromDevice(me, false)).toEqual({
        s: "ok",
        n: 2,
        l: 0,
      });
      expect(delays()).toEqual([]);
    });

    it("after an activity: tries again at about 1, 3, 7 and 15 minutes until the walk is in", async () => {
      const me = await connected("watch-activity@gctp.local");
      fake.imports = [0]; // the phone hasn't uploaded the walk yet
      expect(await garmin.syncFromDevice(me, true)).toEqual({
        s: "ok",
        n: 0,
        l: 1,
      });
      expect(jobs).toEqual([
        {
          name: JOB_FOLLOW_UP,
          data: { userId: me, attempt: 0 },
          opts: expect.objectContaining({ delay: FOLLOW_UP_WAITS_MS[0] }),
        },
      ]);

      // Still nothing; then Garmin is down; then the walk is in → the chain stops.
      fake.imports = [0];
      expect(await garmin.followUp(me, 0)).toBe(0);
      fake.down = true;
      expect(await garmin.followUp(me, 1)).toBe(0);
      fake.imports = [1];
      expect(await garmin.followUp(me, 2)).toBe(1);
      expect(delays()).toEqual(FOLLOW_UP_WAITS_MS.slice(0, 3));

      // The last try queues no more.
      jobs.length = 0;
      expect(await garmin.followUp(me, FOLLOW_UP_WAITS_MS.length - 1)).toBe(0);
      expect(delays()).toEqual([]);
    });

    it("a second device sync within the cooldown doesn't ask Garmin again; after an activity the follow-ups still come", async () => {
      const me = await connected("watch-cooldown@gctp.local");
      fake.imports = [1];
      expect(await garmin.syncFromDevice(me, false)).toEqual({
        s: "ok",
        n: 1,
        l: 0,
      });
      const asked = fake.syncCalls.filter((u) => u === me).length;
      fake.imports = [5]; // would come in if Garmin were asked
      expect(await garmin.syncFromDevice(me, false)).toEqual({
        s: "ok",
        n: 0,
        l: 0,
      });
      expect(await garmin.syncFromDevice(me, true)).toEqual({
        s: "ok",
        n: 0,
        l: 1,
      });
      expect(fake.syncCalls.filter((u) => u === me).length).toBe(asked);
      expect(delays()).toEqual([FOLLOW_UP_WAITS_MS[0]]);
    });

    it("an activity whose walk is already in needs no follow-up", async () => {
      const me = await connected("watch-activity-fast@gctp.local");
      fake.imports = [1];
      expect(await garmin.syncFromDevice(me, true)).toEqual({
        s: "ok",
        n: 1,
        l: 0,
      });
      expect(delays()).toEqual([]);
    });
  });

  it("guards the hand-over route with the service token", () => {
    const ctx = (auth?: string) =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({ headers: auth ? { authorization: auth } : {} }),
        }),
      }) as unknown as ExecutionContext;
    const guard = new GarminSyncGuard(new HttpGarminSync("http://x", TOKEN));
    expect(guard.canActivate(ctx(`Bearer ${TOKEN}`))).toBe(true);
    expect(() => guard.canActivate(ctx("Bearer nope"))).toThrow(
      UnauthorizedException,
    );
    expect(() => guard.canActivate(ctx())).toThrow(UnauthorizedException);
    const offGuard = new GarminSyncGuard(new HttpGarminSync(null, null));
    expect(() => offGuard.canActivate(ctx(`Bearer ${TOKEN}`))).toThrow(
      NotFoundException,
    );
  });
});
