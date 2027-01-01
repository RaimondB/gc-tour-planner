// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Imported walks (FR-A1–FR-A5, ADR-0044) against real PostGIS: visits only
// count the user's own caches, the walked tour ranks first, a walk without a
// tour makes an ad hoc one, storing needs the walks consent, everything is
// owner-scoped, and withdrawing the consent deletes the walks and the ad hoc
// tours. Synthetic tracks only — real walks are personal location data.

import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { Privacy, type Tours } from "@gctp/shared";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ActivitiesRepository } from "../../src/activities/activities.repository.js";
import { ActivitiesService } from "../../src/activities/activities.service.js";
import { PasswordService } from "../../src/auth/password.service.js";
import type { ResetNoticeService } from "../../src/auth/reset-notice.service.js";
import type { SessionService } from "../../src/auth/session.service.js";
import { UsersRepository } from "../../src/auth/users.repository.js";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { FreshnessRepository } from "../../src/freshness/freshness.repository.js";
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

const O: [number, number] = [5.0, 52.0];
const at = (e: number, n = 0): [number, number] => [
  O[0] + e / (111_320 * Math.cos((O[1] * Math.PI) / 180)),
  O[1] + n / 110_574,
];

/** 1 Hz GPX: walk east 1.5 km at 1.25 m/s, searching 5 min at 400 m and 1 km. */
function walkGpx(): string {
  const pts: string[] = [];
  // In the future, so caches inserted by the test are data from before the walk.
  const start = Date.UTC(2030, 5, 1, 9);
  let t = 0;
  for (let e = 0; e <= 1500; e += 1.25) {
    const pause = Math.abs(e - 400) < 0.6 || Math.abs(e - 1000) < 0.6 ? 300 : 0;
    for (let s = 0; s <= pause; s += 1) {
      const [lng, lat] = at(e);
      pts.push(
        `<trkpt lat="${lat}" lon="${lng}"><time>${new Date(start + (t + s) * 1000).toISOString()}</time></trkpt>`,
      );
    }
    t += pause + 1;
  }
  return `<?xml version="1.0"?><gpx version="1.1" creator="test"><trk><name>Test walk</name><trkseg>${pts.join("")}</trkseg></trk></gpx>`;
}

describe("imported walks (ADR-0044, PostGIS via Testcontainers)", () => {
  let pg: PostgresFixture;
  let service: ActivitiesService;
  let privacy: PrivacyService;
  let tours: SavedToursService;
  const xml = walkGpx();

  async function user(email: string): Promise<string> {
    const u = await new UsersRepository(pg.db).create({
      email,
      displayName: email,
      passwordHash: null,
    });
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
    name: string,
    line: [number, number][],
    cacheIds: number[] = [],
  ) {
    const plan: Tours.PlanResult = {
      orderedCacheIds: cacheIds,
      droppedCacheIds: [],
      droppedCaches: [],
      polyline: { type: "LineString", coordinates: line },
      totals: { meters: 1000, seconds: 900, visitMinutes: 0 },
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

  beforeAll(async () => {
    pg = await startPostgres();
    const registry = new ConsentPurgeRegistry();
    privacy = new PrivacyService(
      new PrivacyRepository(pg.db),
      registry,
      new UsersRepository(pg.db),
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
    service = new ActivitiesService(
      new ActivitiesRepository(pg.db),
      new SavedToursRepository(pg.db),
      new PlacesRepository(pg.db),
      privacy,
      registry,
      gpxReader,
    );
    service.onModuleInit();
  }, 120_000);

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("previews: own caches only, walked tour first, nothing stored", async () => {
    const me = await user("walk-preview@gctp.local");
    const other = await user("walk-preview-other@gctp.local");
    const a = await cache(me, "GCWA1", 400, 8);
    const b = await cache(me, "GCWA2", 1000, -5);
    await cache(me, "GCWAFAR", 700, 300);
    await cache(other, "GCWOTHER", 400, 0);
    await pg.db
      .insertInto("cache_finds")
      // Marked found in the app during the walk.
      .values({
        cache_id: b,
        user_id: me,
        source: "manual",
        found_at: new Date("2030-06-01T09:20:00Z"),
      })
      .execute();
    const walked = await tour(me, "Along the walk", [
      at(0),
      at(1500),
      at(0, 20),
    ]);
    const half = await tour(me, "Half of it", [at(0), at(700), at(700, 600)]);
    await tour(me, "Elsewhere", [at(0, 3000), at(1000, 3000)]);
    await tour(other, "Not mine", [at(0), at(1500)]);

    const stored = async () =>
      Number(
        (
          await sql<{
            n: string;
          }>`SELECT count(*) AS n FROM activities`.execute(pg.db)
        ).rows[0]!.n,
      );
    const storedBefore = await stored(); // by other tests
    const p = await service.preview(me, xml);
    expect(p.name).toBe("Test walk");
    expect(p.startedAt).toBe("2030-06-01T09:00:00.000Z");
    expect(p.meters).toBeGreaterThan(1450);
    expect(p.visits.map((v) => [v.cacheId, v.passed, v.outcome])).toEqual([
      [a, false, "pending"],
      [b, false, "found"],
    ]);
    expect(p.visits[1]!.foundByMe).toBe(true);
    expect(p.matches.map((m) => m.tourId)).toEqual([walked, half]);
    expect(p.matches[0]!.overlap).toBeGreaterThan(0.95);
    expect(await stored()).toBe(storedBefore);
  });

  it("rejects a file that is not a recorded walk", async () => {
    const me = await user("walk-bad@gctp.local");
    await expect(
      service.preview(me, `<gpx><rte><rtept lat="52" lon="5"/></rte></gpx>`),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("storing needs the walks consent", async () => {
    const me = await user("walk-noconsent@gctp.local");
    await expect(
      service.create(me, xml, "gpx", { outcomes: [] }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const n = await pg.db
      .selectFrom("tours")
      .select(sql<number>`count(*)::int`.as("n"))
      .where("owner_id", "=", me)
      .executeTakeFirstOrThrow();
    expect(n.n).toBe(0);
  });

  it("stores a walk on a tour, counts it on the list, and is owner-scoped", async () => {
    const me = await user("walk-store@gctp.local");
    const other = await user("walk-store-other@gctp.local");
    await privacy.grant(me, "walks");
    await privacy.grant(other, "walks");
    const a = await cache(me, "GCWS1", 400, 0);
    const t = await tour(me, "My loop", [at(0), at(1500), at(0, 20)], [a]);
    const theirs = await tour(other, "Their loop", [at(0), at(1500)]);

    await expect(
      service.create(me, xml, "gpx", { tourId: theirs, outcomes: [] }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const created = await service.create(me, xml, "gpx", {
      tourId: t,
      outcomes: [{ cacheId: a, outcome: "dnf" }],
    });
    expect(created.tourCreated).toBe(false);
    expect(created.activity.stats.visits).toMatchObject([
      { cacheId: a, outcome: "dnf", outcomeBy: "user", passed: false },
    ]);
    const visit = created.activity.stats.visits[0]!;
    expect(visit.leaveS - visit.arriveS).toBeGreaterThan(300);

    const list = await tours.list(me);
    expect(list.find((x) => x.id === t)).toMatchObject({
      origin: "planned",
      walkCount: 1,
      lastWalkedAt: "2030-06-01T09:00:00.000Z",
    });
    // The map's walked filter reads the same count off the footprints (FR-M16).
    const prints = await tours.footprints(me);
    expect(prints.find((x) => x.id === t)?.walkCount).toBe(1);
    const walks = await service.listForTour(me, t);
    expect(walks).toHaveLength(1);
    expect(walks[0]!.points.length).toBeGreaterThan(100);

    const id = created.activity.id;
    for (const call of [
      () => service.get(other, id),
      () => service.update(other, id, { outcomes: [] }),
      () => service.delete(other, id),
      () => service.listForTour(other, t),
    ])
      await expect(call()).rejects.toBeInstanceOf(NotFoundException);

    // Back to automatic: no sync after the walk yet.
    const updated = await service.update(me, id, {
      outcomes: [{ cacheId: a, outcome: "auto" }],
    });
    expect(updated.stats.visits[0]).toMatchObject({
      outcome: "pending",
      outcomeBy: "auto",
    });

    // Deleting the tour takes its walks along.
    await tours.delete(me, t);
    await expect(service.get(me, id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("outcomes follow the user's finds and syncs after the walk", async () => {
    const me = await user("walk-sync@gctp.local");
    await privacy.grant(me, "walks");
    const a = await cache(me, "GCWY1", 400, 0);
    const b = await cache(me, "GCWY2", 1000, 0);
    const t = await tour(
      me,
      "Synced loop",
      [at(0), at(1500), at(0, 20)],
      [a, b],
    );
    const { activity } = await service.create(me, xml, "gpx", {
      tourId: t,
      outcomes: [],
    });
    const outcomes = async () =>
      Object.fromEntries(
        (await service.get(me, activity.id)).stats.visits.map((v) => [
          v.cacheId,
          v.outcome,
        ]),
      );
    expect(await outcomes()).toEqual({ [a]: "pending", [b]: "pending" });

    // A cache sync after the walk: a found, b unchanged.
    await pg.db
      .updateTable("caches")
      .set({ source_exported_at: new Date("2030-06-02T08:00:00Z") })
      .where("id", "in", [a, b])
      .execute();
    await pg.db
      .insertInto("cache_finds")
      .values({
        cache_id: a,
        user_id: me,
        source: "gpx-finds-import",
        found_at: new Date("2030-06-02T08:00:00Z"),
      })
      .execute();
    // b: minutes at the cache and still unfound → looked for, not found.
    expect(await outcomes()).toEqual({ [a]: "found", [b]: "dnf" });

    // Set by hand wins over the sync.
    await service.update(me, activity.id, {
      outcomes: [{ cacheId: b, outcome: "skipped" }],
    });
    expect(await outcomes()).toEqual({ [a]: "found", [b]: "skipped" });
  });

  it("a cache off the tour's plan counts only once it is found (FR-A3)", async () => {
    const me = await user("walk-offplan@gctp.local");
    await privacy.grant(me, "walks");
    const planned = await cache(me, "GCWP1", 400, 0);
    const searched = await cache(me, "GCWP2", 1000, 0); // minutes there, not planned
    const passed = await cache(me, "GCWP3", 700, 0); // walked by on the way, not planned
    const t = await tour(
      me,
      "Off-plan loop",
      [at(0), at(1500), at(0, 20)],
      [planned],
    );
    const { activity } = await service.create(me, xml, "gpx", {
      tourId: t,
      outcomes: [],
    });
    const counted = async () =>
      (await service.get(me, activity.id)).stats.visits
        .map((v) => v.cacheId)
        .sort();
    const outing = async () =>
      (await service.outings(me)).find((o) => o.tourId === t);

    expect(activity.stats.visits.map((v) => v.cacheId)).toEqual([planned]);
    expect(await counted()).toEqual([planned]);
    expect(await outing()).toMatchObject({ caches: 1, skipped: 0, dnf: 0 });
    // A sync after the walk turns the unfound off-plan stop into nothing, not a DNF.
    await pg.db
      .updateTable("caches")
      .set({ source_exported_at: new Date("2030-06-02T08:00:00Z") })
      .where("id", "in", [planned, searched, passed])
      .execute();
    expect(await outing()).toMatchObject({ caches: 1, dnf: 1, skipped: 0 });

    // An extra find off the plan counts.
    await pg.db
      .insertInto("cache_finds")
      .values({
        cache_id: searched,
        user_id: me,
        source: "gpx-finds-import",
        found_at: new Date("2030-06-01T10:00:00Z"),
      })
      .execute();
    expect(await counted()).toEqual([planned, searched].sort());
    expect(await outing()).toMatchObject({ caches: 2, found: 1, dnf: 1 });
  });

  it("the data version moves with every change a tour or walk read shows (ADR-0053)", async () => {
    const freshness = new FreshnessRepository(pg.db);
    const me = await user("walk-fresh@gctp.local");
    await privacy.grant(me, "walks");
    const a = await cache(me, "GCWF1", 400, 0);
    const t = await tour(me, "Fresh loop", [at(0), at(1500), at(0, 20)]);
    const { activity } = await service.create(me, xml, "gpx", {
      tourId: t,
      outcomes: [],
    });
    const seen = [await freshness.version(me)];
    const moved = async (what: string) => {
      const v = await freshness.version(me);
      expect(seen, what).not.toContain(v);
      seen.push(v);
    };
    expect(await freshness.version(me)).toBe(seen[0]); // nothing changed

    await tours.rename(me, t, "Fresh loop, renamed");
    await moved("rename (tours.updated_at trigger)");
    await service.update(me, activity.id, {
      outcomes: [{ cacheId: a, outcome: "dnf" }],
    });
    await moved("outcome set by hand (activities.updated_at trigger)");
    await pg.db
      .insertInto("cache_finds")
      .values({
        cache_id: a,
        user_id: me,
        source: "gpx-finds-import",
        found_at: new Date("2031-01-01T08:00:00Z"),
      })
      .execute();
    await moved("a find");
    await pg.db
      .updateTable("caches")
      .set({ source_exported_at: new Date("2031-01-02T08:00:00Z") })
      .where("id", "=", a)
      .execute();
    await moved("fresher cache data");
    await service.delete(me, activity.id);
    await moved("walk deleted");
  });

  it("a walk without a tour makes an ad hoc tour; withdrawing the consent deletes walks and ad hoc tours", async () => {
    const me = await user("walk-adhoc@gctp.local");
    await privacy.grant(me, "walks");
    const a = await cache(me, "GCWH1", 400, 0);
    const b = await cache(me, "GCWH2", 1000, 0);
    const planned = await tour(me, "Planned", [at(0, 5000), at(10, 5000)]);
    await service.create(me, xml, "gpx", { tourId: planned, outcomes: [] });

    const created = await service.create(me, xml, "gpx", { outcomes: [] });
    expect(created.tourCreated).toBe(true);
    const adhoc = await tours.getById(me, created.activity.tourId);
    expect(adhoc.origin).toBe("adhoc");
    expect(adhoc.name).toBe("Test walk · 2030-06-01");
    expect(adhoc.plan.orderedCacheIds).toEqual([a, b]);
    expect(adhoc.plan.caches.map((c) => c.code)).toEqual(["GCWH1", "GCWH2"]);
    expect(adhoc.walkCount).toBe(1);

    await privacy.withdraw(me, "walks");
    const left = await tours.list(me);
    expect(left.map((x) => [x.name, x.walkCount])).toEqual([["Planned", 0]]);
    const walks = await pg.db
      .selectFrom("activities")
      .select("id")
      .where("owner_id", "=", me)
      .execute();
    expect(walks).toHaveLength(0);
    expect(Privacy.PRIVACY_VERSION).toBeTruthy();
  });

  it("names an unnamed walk after the village it is around, not a town 5 km away", async () => {
    const me = await user("walk-place@gctp.local");
    await privacy.grant(me, "walks");
    for (const [id, place, name, e, n] of [
      [1, "village", "Elmwick", 750, 200],
      [2, "town", "Marketbridge", 750, 5000],
    ] as const) {
      const [lng, lat] = at(e, n);
      await sql`
        INSERT INTO place_points (osm_id, place, name, geom)
        VALUES (${id}, ${place}, ${name},
          ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326))
      `.execute(pg.db);
    }
    const unnamed = xml.replace("<name>Test walk</name>", "");
    const created = await service.create(me, unnamed, "gpx", { outcomes: [] });
    const adhoc = await tours.getById(me, created.activity.tourId);
    expect(adhoc.name).toBe("Walk in Elmwick · 2030-06-01");
  });

  it("still imports a walk when the place lookup fails", async () => {
    const me = await user("walk-noplace@gctp.local");
    await privacy.grant(me, "walks");
    const failing = new ActivitiesService(
      new ActivitiesRepository(pg.db),
      new SavedToursRepository(pg.db),
      {
        resolvePlaceLabel: () => Promise.reject(new Error("no database")),
      } as unknown as PlacesRepository,
      privacy,
      new ConsentPurgeRegistry(),
      gpxReader,
    );
    const unnamed = xml.replace("<name>Test walk</name>", "");
    const created = await failing.create(me, unnamed, "gpx", { outcomes: [] });
    const adhoc = await tours.getById(me, created.activity.tourId);
    expect(adhoc.name).toBe("Walk · 2030-06-01");
  });
});
