// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Tours } from "@gctp/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { SavedToursRepository } from "../../src/saved-tours/saved-tours.repository.js";
import { SavedToursService } from "../../src/saved-tours/saved-tours.service.js";
import { makeUser } from "./integration-helpers.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

async function insertCache(
  fixture: PostgresFixture,
  ownerId: string,
  code: string,
  lng: number,
  lat: number,
): Promise<number> {
  const row = await fixture.db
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
  return Number(row.id);
}

/** Minimal valid PlanResult over the supplied caches, parked at `parkAt`. */
function makePlan(
  cacheIds: number[],
  parkAt: [number, number],
  opts: { fallback?: boolean; meters?: number; seconds?: number } = {},
): Tours.PlanResult {
  return {
    orderedCacheIds: cacheIds,
    droppedCacheIds: [],
    polyline: {
      type: "LineString",
      coordinates: [parkAt, [parkAt[0] + 0.001, parkAt[1]], parkAt],
    },
    totals: {
      meters: opts.meters ?? 1234.5,
      seconds: opts.seconds ?? 678.9,
      visitMinutes: 10,
    },
    parking: {
      type: opts.fallback ? "osrm-nearest" : "user",
      point: { type: "Point", coordinates: parkAt },
      reason: "test",
      fallback: opts.fallback ?? false,
    },
    scoreBreakdown: { density: 0.8, budgetFit: 1 },
    legs: [],
  };
}

describe("M6-γ saved-tours persistence (PostGIS via Testcontainers)", () => {
  let pg: PostgresFixture;
  let service: SavedToursService;
  let ownerId: string;
  let otherId: string;
  let cacheIds: number[];
  const park: [number, number] = [5.12, 52.09];

  beforeAll(async () => {
    pg = await startPostgres();

    const owner = await pg.db
      .insertInto("users")
      .values({ email: "m6g@gctp.local", display_name: "M6γ Owner" })
      .returning("id")
      .executeTakeFirstOrThrow();
    ownerId = owner.id;
    const other = await pg.db
      .insertInto("users")
      .values({ email: "m6g-other@gctp.local", display_name: "Other" })
      .returning("id")
      .executeTakeFirstOrThrow();
    otherId = other.id;

    cacheIds = [
      await insertCache(pg, ownerId, "GCM6G01", 5.12, 52.09),
      await insertCache(pg, ownerId, "GCM6G02", 5.122, 52.091),
    ];

    service = new SavedToursService(
      new SavedToursRepository(pg.db),
      new CachesRepository(pg.db),
    );
  });

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("save persists typed columns, the stored plan, and a baked cache snapshot", async () => {
    // Parse through the wire schema first, exactly as the controller does — so
    // the name trim (a schema concern, not the service's) is exercised too.
    const input = Tours.SaveTourInput.parse({
      name: "  Forest loop  ",
      plan: makePlan(cacheIds, park, { meters: 1234.5, seconds: 678.9 }),
    });
    const detail = await service.save(ownerId, input);

    // Wire shape is valid.
    expect(() => Tours.SavedTourDetail.parse(detail)).not.toThrow();

    expect(detail.name).toBe("Forest loop"); // trimmed by SaveTourInput
    expect(detail.totalMeters).toBeCloseTo(1234.5, 1);
    expect(detail.totalSeconds).toBeCloseTo(678.9, 1);
    expect(detail.cacheCount).toBe(2);
    expect(detail.isShared).toBe(false);
    expect(detail.startPoint.coordinates).toEqual(park);
    // parking_point set (not a fallback).
    expect(detail.parkingPoint?.coordinates).toEqual(park);
    // The denormalised snapshot carries both owned caches.
    expect(detail.plan.caches).toHaveLength(2);
    expect(new Set(detail.plan.caches.map((c) => c.id))).toEqual(
      new Set(cacheIds),
    );
    expect(detail.plan.caches[0]).toHaveProperty("code");
    expect(detail.plan.caches[0]).toHaveProperty("location");
    // The full PlanResult survived the round-trip.
    expect(detail.plan.orderedCacheIds).toEqual(cacheIds);
    expect(detail.plan.scoreBreakdown).toEqual({ density: 0.8, budgetFit: 1 });
  });

  it("parking_point is NULL when the planner fell back to the centroid", async () => {
    const detail = await service.save(ownerId, {
      name: "Fallback tour",
      plan: makePlan(cacheIds, park, { fallback: true }),
    });
    expect(detail.parkingPoint).toBeNull();
    // start_point is still set — it's the loop anchor.
    expect(detail.startPoint.coordinates).toEqual(park);
  });

  it("list is owner-scoped, newest-first, with lean summaries", async () => {
    const lister = await makeUser(pg.db);
    for (const name of ["Forest loop", "Fallback tour"])
      await service.save(lister, { name, plan: makePlan([], park) });
    const list = await service.list(lister);
    // Newest first.
    expect(list.map((t) => t.name)).toEqual(["Fallback tour", "Forest loop"]);
    expect(list.every((t) => t.isShared === false)).toBe(true);
    // Summary now carries the start anchor for client-side proximity (ADR-location).
    expect(list[0]!.startPoint.coordinates).toEqual(park);
    // Other user sees none of them.
    expect(await service.list(otherId)).toHaveLength(0);
  });

  it("getById returns full detail for the owner, 404 cross-tenant", async () => {
    const saved = await service.save(ownerId, {
      name: "Openable",
      plan: makePlan(cacheIds, park),
    });
    const fetched = await service.getById(ownerId, saved.id);
    expect(fetched.id).toBe(saved.id);
    expect(fetched.plan.caches).toHaveLength(2);

    await expect(service.getById(otherId, saved.id)).rejects.toThrow(
      /not found/i,
    );
  });

  it("rename updates the name; cross-tenant rename 404s", async () => {
    const saved = await service.save(ownerId, {
      name: "Before",
      plan: makePlan(cacheIds, park),
    });
    const renamed = await service.rename(ownerId, saved.id, "After");
    expect(renamed.name).toBe("After");
    expect((await service.getById(ownerId, saved.id)).name).toBe("After");

    await expect(service.rename(otherId, saved.id, "Hijack")).rejects.toThrow(
      /not found/i,
    );
    expect((await service.getById(ownerId, saved.id)).name).toBe("After");
  });

  it("delete removes the row; cross-tenant delete 404s and leaves it intact", async () => {
    const saved = await service.save(ownerId, {
      name: "Doomed",
      plan: makePlan(cacheIds, park),
    });

    await expect(service.delete(otherId, saved.id)).rejects.toThrow(
      /not found/i,
    );
    // Still there for the owner.
    expect((await service.getById(ownerId, saved.id)).id).toBe(saved.id);

    await service.delete(ownerId, saved.id);
    await expect(service.getById(ownerId, saved.id)).rejects.toThrow(
      /not found/i,
    );
  });

  it("map snapshot round-trips, flips hasPreview, and is owner-scoped (FR-W4)", async () => {
    const saved = await service.save(ownerId, {
      name: "Snapshotted",
      plan: makePlan(cacheIds, park),
    });
    // Fresh save has no snapshot yet.
    expect(saved.hasPreview).toBe(false);
    expect((await service.list(ownerId))[0]!.hasPreview).toBe(false);

    const bytes = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x01, 0x02]);
    await service.savePreview(ownerId, saved.id, bytes, "image/webp");

    // hasPreview now true on both detail and the lean summary.
    expect((await service.getById(ownerId, saved.id)).hasPreview).toBe(true);
    const summary = (await service.list(ownerId)).find(
      (t) => t.id === saved.id,
    );
    expect(summary?.hasPreview).toBe(true);

    // Bytes + mime read back verbatim.
    const preview = await service.getPreview(ownerId, saved.id);
    expect(preview.mime).toBe("image/webp");
    expect(Buffer.compare(preview.image, bytes)).toBe(0);

    // Cross-tenant store and read both 404.
    await expect(
      service.savePreview(otherId, saved.id, bytes, "image/webp"),
    ).rejects.toThrow(/not found/i);
    await expect(service.getPreview(otherId, saved.id)).rejects.toThrow(
      /not found/i,
    );
  });

  it("getPreview 404s when no snapshot has been captured (FR-W4)", async () => {
    const saved = await service.save(ownerId, {
      name: "No snapshot",
      plan: makePlan(cacheIds, park),
    });
    await expect(service.getPreview(ownerId, saved.id)).rejects.toThrow(
      /not found/i,
    );
  });

  it("snapshot omits caches the owner no longer has (FR-P1.3)", async () => {
    // A tour referencing an id the owner doesn't own → that id is absent from
    // the baked snapshot rather than breaking the save.
    const detail = await service.save(ownerId, {
      name: "Partial",
      plan: makePlan([...cacheIds, 9_999_999], park),
    });
    expect(detail.plan.caches).toHaveLength(2);
    // orderedCacheIds still records the missing id verbatim.
    expect(detail.plan.orderedCacheIds).toContain(9_999_999);
  });

  it("a tour with a cache deleted since it was planned can be saved, and marks it as missing", async () => {
    const gone = await insertCache(pg, ownerId, "GCM6GDEL", 5.121, 52.09);
    const input = {
      name: "One gone",
      plan: makePlan([...cacheIds, gone], park),
    };
    const before = await service.save(ownerId, input);
    expect(before.unavailableCaches).toEqual([]);
    await pg.db.deleteFrom("caches").where("id", "=", String(gone)).execute();

    const missing = [{ id: gone, status: "missing" }];
    const asNew = await service.save(ownerId, input);
    expect(asNew.unavailableCaches).toEqual(missing);
    const changed = await service.update(ownerId, before.id, input);
    expect(changed.unavailableCaches).toEqual(missing);
    expect(changed.plan.orderedCacheIds).toEqual([...cacheIds, gone]);
  });

  it("a skipped cache that is gone is left out of the read, so Replan doesn't 404 (ADR-0056)", async () => {
    // Repro: an old plan skipped an Adventure Lab stage the dedup later deleted
    // without a code to repoint it by. Replan sends the plan's stops + skipped
    // caches, and the planner 404s on the id the user no longer has.
    const gone = await insertCache(pg, ownerId, "GCM6GGONE", 5.121, 52.09);
    const plan: Tours.PlanResult = {
      ...makePlan(cacheIds, park),
      droppedCacheIds: [gone, cacheIds[0]!],
      droppedCaches: [
        { id: gone, reason: "budget" },
        { id: cacheIds[0]!, reason: "fringe" },
      ],
    };
    const saved = await service.save(ownerId, { name: "Skipped gone", plan });
    await pg.db.deleteFrom("caches").where("id", "=", String(gone)).execute();
    const detail = await service.getById(ownerId, saved.id);
    expect(detail.plan.droppedCacheIds).toEqual([cacheIds[0]]);
    expect(detail.plan.droppedCaches).toEqual([
      { id: cacheIds[0], reason: "fringe" },
    ]);
  });

  // ── M6-δ sharing (FR-P3 / ADR-0022) ──────────────────────────────────────

  it("share mints an opaque slug, is idempotent, and the public read drops internals", async () => {
    const saved = await service.save(ownerId, {
      name: "Shareable",
      plan: makePlan(cacheIds, park),
    });
    const res = await service.share(ownerId, saved.id);
    expect(res.slug).toMatch(/^[a-z2-7]{16}$/); // 16-char base32, ~80 bits
    expect(res.path).toBe(`/shared/${res.slug}`);
    // Idempotent: re-sharing returns the same slug.
    expect((await service.share(ownerId, saved.id)).slug).toBe(res.slug);
    expect((await service.getById(ownerId, saved.id)).isShared).toBe(true);

    // Public read carries only the safe subset.
    const shared = await service.getSharedBySlug(res.slug);
    expect(() => Tours.SharedTour.parse(shared)).not.toThrow();
    expect(shared.name).toBe("Shareable");
    expect(shared.caches).toHaveLength(2);
    expect(shared.totals.meters).toBeCloseTo(1234.5, 1);
    expect(shared.parking?.coordinates).toEqual(park);
    // No score breakdown / owner identity / per-leg / dropped leak.
    expect(shared).not.toHaveProperty("scoreBreakdown");
    expect(shared).not.toHaveProperty("ownerId");
    expect(shared).not.toHaveProperty("legs");
    expect(shared).not.toHaveProperty("droppedCaches");

    // Cross-tenant share is a 404 (and mints nothing).
    await expect(service.share(otherId, saved.id)).rejects.toThrow(
      /not found/i,
    );
  });

  it("unshare revokes the slug; the old link 404s, cross-tenant unshare 404s", async () => {
    const saved = await service.save(ownerId, {
      name: "Revoke me",
      plan: makePlan(cacheIds, park),
    });
    const { slug } = await service.share(ownerId, saved.id);
    expect((await service.getSharedBySlug(slug)).name).toBe("Revoke me");

    // Cross-tenant unshare 404s and leaves the share intact.
    await expect(service.unshare(otherId, saved.id)).rejects.toThrow(
      /not found/i,
    );
    expect((await service.getSharedBySlug(slug)).name).toBe("Revoke me");

    await service.unshare(ownerId, saved.id);
    await expect(service.getSharedBySlug(slug)).rejects.toThrow(/not found/i);
    expect((await service.getById(ownerId, saved.id)).isShared).toBe(false);
  });

  it("getSharedBySlug 404s for an unknown slug", async () => {
    await expect(service.getSharedBySlug("zzzzzzzzzzzzzzzz")).rejects.toThrow(
      /not found/i,
    );
  });

  it("a shared tour dots the stretches with no mapped path (ADR-0051)", async () => {
    const plan = makePlan(cacheIds, park);
    const [a, b, c] = plan.polyline.coordinates as [number, number][];
    // Two legs joined into the polyline a→b→a; the second ends off-path.
    plan.legs = [
      {
        index: 0,
        fromCacheId: 0,
        toCacheId: cacheIds[0]!,
        meters: 70,
        seconds: 50,
        geometry: { type: "LineString", coordinates: [a!, b!] },
        alternatives: [
          {
            meters: 70,
            seconds: 50,
            geometry: { type: "LineString", coordinates: [a!, b!] },
          },
        ],
        selectedAlternativeIndex: 0,
      },
      {
        index: 1,
        fromCacheId: cacheIds[0]!,
        toCacheId: 0,
        meters: 70,
        seconds: 50,
        geometry: { type: "LineString", coordinates: [b!, c!] },
        offPath: [[0, 1]],
        alternatives: [
          {
            meters: 70,
            seconds: 50,
            geometry: { type: "LineString", coordinates: [b!, c!] },
            offPath: [[0, 1]],
          },
        ],
        selectedAlternativeIndex: 0,
      },
    ];
    const saved = await service.save(ownerId, { name: "Field edge", plan });
    const { slug } = await service.share(ownerId, saved.id);
    const shared = await service.getSharedBySlug(slug);
    // Ranges on the polyline only — still no per-leg detail.
    expect(shared.offPath).toEqual([[1, 2]]);
    expect(shared).not.toHaveProperty("legs");
  });

  it("a fallback-parking tour shares with a null parking point", async () => {
    const saved = await service.save(ownerId, {
      name: "Centroid share",
      plan: makePlan(cacheIds, park, { fallback: true }),
    });
    const { slug } = await service.share(ownerId, saved.id);
    expect((await service.getSharedBySlug(slug)).parking).toBeNull();
  });

  // ── M6 edit-and-resave (FR-P2.4) ─────────────────────────────────────────

  it("the map image goes with the route it shows; a rename, a share and another user leave it (FR-W4)", async () => {
    const owner = await makeUser(pg.db);
    const own = await insertCache(pg, owner, "GCM6G01", 5.12, 52.09);
    const saved = await service.save(owner, {
      name: "Pictured",
      plan: makePlan([own], park),
    });
    const bytes = Buffer.from([5, 6, 7, 8]);
    await service.savePreview(owner, saved.id, bytes, "image/webp");
    const keepsImage = async () => {
      expect((await service.getById(owner, saved.id)).hasPreview).toBe(true);
      const { image } = await service.getPreview(owner, saved.id);
      expect(Buffer.compare(image, bytes)).toBe(0);
    };

    const renamed = await service.rename(owner, saved.id, "Renamed");
    expect(renamed.hasPreview).toBe(true);
    await service.share(owner, saved.id);
    await service.unshare(owner, saved.id);
    await keepsImage();

    const route = {
      name: "Rerouted",
      plan: makePlan([own], park, { meters: 2222 }),
    };
    await expect(service.update(otherId, saved.id, route)).rejects.toThrow(
      /not found/i,
    );
    await keepsImage();

    const updated = await service.update(owner, saved.id, route);
    expect(updated.hasPreview).toBe(false);
    expect((await service.getById(owner, saved.id)).hasPreview).toBe(false);
    expect((await service.list(owner))[0]!.hasPreview).toBe(false);
    await expect(service.getPreview(owner, saved.id)).rejects.toThrow(
      /not found/i,
    );
  });

  it("update overwrites route + snapshot, preserves created_at / share; 404 cross-tenant", async () => {
    const saved = await service.save(ownerId, {
      name: "Editable",
      plan: makePlan(cacheIds, park, { meters: 1000, seconds: 500 }),
    });
    const createdAt = saved.createdAt;
    const { slug } = await service.share(ownerId, saved.id);

    // Cross-tenant update 404s and changes nothing.
    await expect(
      service.update(otherId, saved.id, {
        name: "Hijack",
        plan: makePlan(cacheIds, park, { meters: 9 }),
      }),
    ).rejects.toThrow(/not found/i);
    expect((await service.getById(ownerId, saved.id)).name).toBe("Editable");

    // Owner overwrites with a re-planned route (drop one cache, new totals).
    const newPark: [number, number] = [5.13, 52.1];
    const updated = await service.update(ownerId, saved.id, {
      name: "Edited",
      plan: makePlan([cacheIds[0]!], newPark, { meters: 2222, seconds: 999 }),
    });
    expect(updated.name).toBe("Edited");
    expect(updated.totalMeters).toBeCloseTo(2222, 0);
    expect(updated.startPoint.coordinates).toEqual(newPark);
    expect(updated.plan.orderedCacheIds).toEqual([cacheIds[0]]);
    // Snapshot re-derived (one cache now).
    expect(updated.plan.caches).toHaveLength(1);
    // created_at preserved (same row, not re-inserted).
    expect(updated.createdAt).toBe(createdAt);
    // Share preserved — the slug still resolves and reflects the new name.
    expect(updated.isShared).toBe(true);
    expect((await service.getSharedBySlug(slug)).name).toBe("Edited");
  });

  // ── Feature 2: saved-tour cache exclusion from discovery (ADR-0038) ───────

  it("savedCacheIds returns the owner's union, deduped and owner-scoped", async () => {
    const repo = new SavedToursRepository(pg.db);
    // Fresh owner so the union is exactly what these two tours reference.
    const u = await pg.db
      .insertInto("users")
      .values({ email: "f2-union@gctp.local", display_name: "F2" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const a = await insertCache(pg, u.id, "GCF2A", 5.2, 52.2);
    const b = await insertCache(pg, u.id, "GCF2B", 5.201, 52.201);
    const c = await insertCache(pg, u.id, "GCF2C", 5.202, 52.202);
    const svc = new SavedToursService(repo, new CachesRepository(pg.db));

    expect(await repo.savedCacheIds(u.id)).toEqual([]);

    await svc.save(u.id, { name: "T1", plan: makePlan([a, b], [5.2, 52.2]) });
    // Second tour shares cache `b` — the union must dedup it.
    await svc.save(u.id, { name: "T2", plan: makePlan([b, c], [5.2, 52.2]) });

    const ids = await repo.savedCacheIds(u.id);
    expect(new Set(ids)).toEqual(new Set([a, b, c]));
    expect(ids.length).toBe(3); // distinct — `b` not duplicated
    // Owner-scoped: a different user sees none of it.
    expect(await repo.savedCacheIds(otherId)).toHaveLength(0);
  });

  it("find(excludeCacheIds) drops the anti-join set and keeps the rest", async () => {
    const cachesRepo = new CachesRepository(pg.db);
    const u = await pg.db
      .insertInto("users")
      .values({ email: "f2-antijoin@gctp.local", display_name: "F2aj" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const a = await insertCache(pg, u.id, "GCF2D", 5.3, 52.3);
    const b = await insertCache(pg, u.id, "GCF2E", 5.301, 52.301);

    const center: [number, number] = [5.3, 52.3];
    const all = await cachesRepo.find({ ownerId: u.id, center, radiusM: 2000 });
    expect(new Set(all.map((c) => c.id))).toEqual(new Set([a, b]));

    const filtered = await cachesRepo.find({
      ownerId: u.id,
      center,
      radiusM: 2000,
      excludeCacheIds: [a],
    });
    expect(filtered.map((c) => c.id)).toEqual([b]);
  });

  // ── Feature 1: saved-tour footprints for the planner-map layer ────────────

  it("footprints returns a simplified GeoJSON LineString, owner-scoped", async () => {
    const repo = new SavedToursRepository(pg.db);
    const u = await pg.db
      .insertInto("users")
      .values({ email: "f1-footprints@gctp.local", display_name: "F1" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const a = await insertCache(pg, u.id, "GCF1A", 5.4, 52.4);
    const b = await insertCache(pg, u.id, "GCF1B", 5.401, 52.401);
    const svc = new SavedToursService(repo, new CachesRepository(pg.db));
    await svc.save(u.id, {
      name: "Footprint",
      plan: makePlan([a, b], [5.4, 52.4]),
    });

    const prints = await repo.footprints(u.id);
    expect(prints).toHaveLength(1);
    expect(prints[0]!.name).toBe("Footprint");
    const geom = JSON.parse(prints[0]!.geom_geojson) as {
      type: string;
      coordinates: [number, number][];
    };
    expect(geom.type).toBe("LineString");
    expect(geom.coordinates.length).toBeGreaterThanOrEqual(2);

    // The tour's caches ride along, as numbers on the wire (ADR-0047).
    const wire = await svc.footprints(u.id);
    expect(wire[0]!.cacheIds).toEqual([a, b]);
    expect(wire[0]!.walkCount).toBe(0);

    // Owner-scoped: another user gets nothing.
    expect(await repo.footprints(otherId)).toHaveLength(0);
  });
});
