// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Which tours can be shared (ADR-0022 point 8): not one with a mystery, multi,
// letterbox, Wherigo or unknown cache, nor one with a cache missing from its
// stored list. On real PostGIS, and the public read over HTTP. The link is made
// in the repository, as a link that existed before the tour got such a cache.

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Tours } from "@gctp/shared";
import { sql } from "kysely";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { SavedToursRepository } from "../../src/saved-tours/saved-tours.repository.js";
import { SavedToursService } from "../../src/saved-tours/saved-tours.service.js";
import { SharedTourController } from "../../src/saved-tours/shared-tour.controller.js";
import { makeUser } from "./integration-helpers.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const AT: [number, number] = [5.01, 52.01];

function plan(ids: number[]): Tours.PlanResult {
  return {
    orderedCacheIds: ids,
    droppedCacheIds: [],
    droppedCaches: [],
    polyline: { type: "LineString", coordinates: [AT, [5.02, 52.01], AT] },
    totals: { meters: 1000, seconds: 900, visitMinutes: 10 },
    parking: {
      type: "user",
      point: { type: "Point", coordinates: AT },
      reason: "test",
      fallback: false,
    },
    scoreBreakdown: {},
    legs: [],
  };
}

const refusedWith = (code: string) => ({ status: 409, response: { code } });

describe("which tours can be shared", () => {
  let pg: PostgresFixture;
  let app: INestApplication;
  let service: SavedToursService;
  let repo: SavedToursRepository;
  let owner: string;
  let made = 0;

  beforeAll(async () => {
    pg = await startPostgres();
    repo = new SavedToursRepository(pg.db);
    service = new SavedToursService(repo, new CachesRepository(pg.db));
    const moduleRef = await Test.createTestingModule({
      controllers: [SharedTourController],
      providers: [{ provide: SavedToursService, useValue: service }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await stopPostgres(pg);
  });

  beforeEach(async () => {
    owner = await makeUser(pg.db);
  });

  async function cache(type: string): Promise<number> {
    const code = `GCSH${++made}`;
    const row = await pg.db
      .insertInto("caches")
      .values({
        owner_id: owner,
        source: "gpx",
        source_id: code,
        code,
        type,
        name: `${code} name`,
        location: sql<string>`ST_SetSRID(ST_MakePoint(${AT[0]}, ${AT[1]}), 4326)::geography`,
        raw: { test: true },
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return Number(row.id);
  }

  const save = (ids: number[]) =>
    service.save(owner, { name: "Loop", plan: plan(ids) });
  const open = (slug: string) =>
    request(app.getHttpServer()).get(`/shared/${slug}`);
  const isShared = async (id: string) =>
    (await service.getById(owner, id)).isShared;

  describe.each(["Mystery", "Multi", "Letterbox", "Wherigo", "Other"])(
    "a tour with a %s",
    (type) => {
      it("isn't available by an existing link", async () => {
        const tour = await save([
          await cache("Traditional"),
          await cache(type),
        ]);
        const slug = (await repo.share(owner, tour.id))!;
        await open(slug).expect(404);
      });

      it("can't be shared, and gets no link", async () => {
        const tour = await save([
          await cache("Traditional"),
          await cache(type),
        ]);
        await expect(service.share(owner, tour.id)).rejects.toMatchObject(
          refusedWith("hidden_cache_type"),
        );
        expect(await isShared(tour.id)).toBe(false);
      });
    },
  );

  it("a tour with only other types is shared and opened as before", async () => {
    const ids: number[] = [];
    for (const type of [
      "Traditional",
      "EarthCache",
      "Event",
      "CITO",
      "Virtual",
      "Webcam",
      "Adventure Lab",
    ])
      ids.push(await cache(type));
    const { slug } = await service.share(owner, (await save(ids)).id);
    const { body } = await open(slug).expect(200);
    expect(body.caches).toHaveLength(7);
    expect(body.polyline).toEqual(plan([]).polyline);
  });

  it("a tour without caches can be shared", async () => {
    const { slug } = await service.share(owner, (await save([])).id);
    await open(slug).expect(200);
  });

  it("a type this version doesn't know counts as one that can't be shared", async () => {
    const tour = await save([await cache("Traditional")]);
    const slug = (await repo.share(owner, tour.id))!;
    await pg.db
      .updateTable("tours")
      .set({
        plan: JSON.stringify({
          ...tour.plan,
          caches: [{ ...tour.plan.caches[0]!, type: "Type of 2040" }],
        }),
      } as never)
      .where("id", "=", tour.id)
      .execute();
    await open(slug).expect(404);
    await expect(service.share(owner, tour.id)).rejects.toMatchObject(
      refusedWith("hidden_cache_type"),
    );
  });

  it("a cache missing from the saved tour: its type is unknown", async () => {
    const tour = await save([await cache("Traditional"), 9_999_999]);
    const slug = (await repo.share(owner, tour.id))!;
    await open(slug).expect(404);
    await expect(service.share(owner, tour.id)).rejects.toMatchObject(
      refusedWith("missing_cache"),
    );
  });

  it("a link stops when a mystery is added, and works again without it", async () => {
    const trad = await cache("Traditional");
    const mystery = await cache("Mystery");
    const tour = await save([trad]);
    const { slug } = await service.share(owner, tour.id);
    await open(slug).expect(200);

    const saveWith = (ids: number[]) =>
      service.update(owner, tour.id, { name: "Loop", plan: plan(ids) });
    await saveWith([trad, mystery]);
    await open(slug).expect(404);
    // Copying the link says so too; the link itself stays.
    await expect(service.share(owner, tour.id)).rejects.toMatchObject(
      refusedWith("hidden_cache_type"),
    );
    expect(await isShared(tour.id)).toBe(true);

    await saveWith([trad]);
    await open(slug).expect(200);
    expect((await service.share(owner, tour.id)).slug).toBe(slug);
  });

  it("Stop sharing still ends the link of such a tour for good", async () => {
    const tour = await save([await cache("Multi")]);
    await repo.share(owner, tour.id);
    await service.unshare(owner, tour.id);
    expect(await isShared(tour.id)).toBe(false);
  });

  it("another user learns nothing about such a tour", async () => {
    const tour = await save([await cache("Mystery")]);
    const other = await makeUser(pg.db);
    await expect(service.share(other, tour.id)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("no browser or server in between may keep an answer", async () => {
    const tour = await save([await cache("Traditional")]);
    const { slug } = await service.share(owner, tour.id);
    const found = await open(slug).expect(200);
    const unknown = await open("zzzzzzzzzzzzzzzz").expect(404);
    for (const res of [found, unknown])
      expect(res.headers["cache-control"]).toBe("private, no-store");
  });
});
