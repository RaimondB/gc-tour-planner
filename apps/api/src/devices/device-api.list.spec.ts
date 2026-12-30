// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ExecutionContext, INestApplication } from "@nestjs/common";
import { ThrottlerModule } from "@nestjs/throttler";
import { Test } from "@nestjs/testing";
import { Devices } from "@gctp/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CachesRepository } from "../caches/caches.repository.js";
import { GarminService } from "../garmin/garmin.service.js";
import type {
  SavedToursRepository,
  TourSummaryRow,
} from "../tours/saved-tours.repository.js";
import type { CourseService } from "./course-service.client.js";
import { DeviceApiController } from "./device-api.controller.js";
import { DeviceAuthGuard } from "./device-auth.guard.js";
import { DeviceToursService } from "./device-tours.service.js";

let tokens = 0;

/** The device routes over this service, for a device of `user-1`. */
async function startApp(
  tours: Pick<DeviceToursService, "list">,
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ThrottlerModule.forRoot({
        throttlers: [{ name: "default", ttl: 60_000, limit: 1000 }],
      }),
    ],
    controllers: [DeviceApiController],
    providers: [
      { provide: DeviceToursService, useValue: tours },
      { provide: GarminService, useValue: {} },
    ],
  })
    .overrideGuard(DeviceAuthGuard)
    .useValue({
      canActivate: (ctx: ExecutionContext) => {
        const req = ctx.switchToHttp().getRequest();
        // A token per request, so that no test runs into the rate limit.
        req.deviceActor = {
          tokenId: `t${(tokens += 1)}`,
          userId: "user-1",
          scopes: ["device:tours:read"],
        };
        return true;
      },
    })
    .compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return app;
}

/**
 * The tour list's `n` and `X-GCTP-Near` over HTTP (FR-D2.5): what reaches the
 * service, and what is refused. The ordering itself is covered against
 * PostGIS in devices.integration.spec.ts.
 */
describe("device tour list: count and rough position", () => {
  let app: INestApplication;
  let calls: unknown[][] = [];

  beforeAll(async () => {
    app = await startApp({
      list: async (...args: unknown[]) => {
        calls.push(args);
        return { v: 1, t: [], all: true, tag: "0123456789abcdef" };
      },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    calls = [];
  });

  const list = (path: string) => request(app.getHttpServer()).get(path);

  it("passes the count and the position, rounded to ~1 km", async () => {
    await list("/device/v1/tours?w=0&n=20")
      .set("X-GCTP-Near", "48.85837,2.29448")
      .expect(200);
    await list("/device/v1/tours?w=0&n=100").expect(200);
    expect(calls).toEqual([
      ["user-1", "open", { max: 20, near: [48.86, 2.29] }],
      ["user-1", "open", { max: 100, near: null }],
    ]);
  });

  it("without them: the full list, newest first", async () => {
    await list("/device/v1/tours?w=1").expect(200);
    expect(calls).toEqual([["user-1", "both", { max: undefined, near: null }]]);
  });

  it("refuses a count out of range and a malformed position", async () => {
    await list("/device/v1/tours?n=0").expect(400);
    await list("/device/v1/tours?n=101").expect(400);
    await list("/device/v1/tours").set("X-GCTP-Near", "here").expect(400);
    expect(calls).toEqual([]);
  });
});

/** The limits of the answer, `all` and `tag` (FR-D2.8), as a device gets them. */
describe("device tour list: how much fits, and what changed", () => {
  let app: INestApplication;
  let saved: TourSummaryRow[] = [];

  beforeAll(async () => {
    app = await startApp(
      new DeviceToursService(
        { list: async () => saved } as unknown as SavedToursRepository,
        { enabled: false } as CourseService,
        {} as CachesRepository,
      ),
    );
  });

  afterAll(async () => {
    await app?.close();
  });

  /** Tours 1 to `count`, each starting further north than the one before. */
  function tours(
    count: number,
    { name = "Made-up Heath", walks = 0, from = 1 } = {},
  ): TourSummaryRow[] {
    return Array.from({ length: count }, (_, i) => {
      const nr = from + i;
      return {
        id: `00000000-0000-4000-8000-${String(nr).padStart(12, "0")}`,
        name: `${name} ${nr}`,
        total_meters: "8312.4",
        cache_count: 14,
        walk_count: walks,
        updated_at: new Date(Date.UTC(2026, 0, 1, 0, 0, nr)),
        start_geojson: JSON.stringify({
          type: "Point",
          coordinates: [5.12345, 10 + nr / 10],
        }),
      } as TourSummaryRow;
    });
  }

  async function get(query: string, near?: string) {
    const req = request(app.getHttpServer()).get(`/device/v1/tours?${query}`);
    if (near) req.set("X-GCTP-Near", near);
    const res = await req.expect(200);
    return { body: res.body, bytes: Buffer.byteLength(res.text, "utf8") };
  }
  async function getList(query: string, near?: string) {
    const { body, bytes } = await get(query, near);
    expect(bytes).toBeLessThanOrEqual(Devices.DEVICE_TOUR_LIST_BYTES);
    return { ...Devices.DeviceTourList.strict().parse(body), bytes };
  }
  const SAME = { v: 1, same: true };
  /** `n` characters of two bytes each. */
  const accents = (n: number) => "éëïöü".repeat(n).slice(0, n);

  it("gives all 75 tours to walk when asked for 100, and says so", async () => {
    saved = tours(75);
    const { t, all } = await getList("w=0&n=100");
    expect(t.map(([id]) => id)).toEqual(saved.map((r) => r.id));
    expect(all).toBe(true);
  });

  /** Without a walk: `found` of the 14 caches found, `left` still to find. */
  const withFinds = (row: TourSummaryRow, found: number, left: number) => ({
    ...row,
    found_count: found,
    still_to_find: left,
  });

  it("leaves out a tour without a walk when all its caches are found (FR-D4)", async () => {
    const [toDo, partly, allFound] = tours(3) as [
      TourSummaryRow,
      TourSummaryRow,
      TourSummaryRow,
    ];
    saved = [
      withFinds(allFound, 14, 0),
      withFinds(partly, 13, 1),
      withFinds(toDo, 0, 14),
    ];
    const open = await getList("w=0&n=100");
    expect(open.t.map((r) => [r[0], r[5]])).toEqual([
      [partly.id, 0],
      [toDo.id, 0],
    ]);
    // Nothing to do is missing: a device may drop the done one's course.
    expect(open.all).toBe(true);
  });

  it("lists a done tour without a walk with the walked ones, as one walk", async () => {
    const [toDo, allFound] = tours(2) as [TourSummaryRow, TourSummaryRow];
    const walked = tours(1, { walks: 3, from: 101 })[0]!;
    saved = [
      withFinds(allFound, 14, 0),
      withFinds(walked, 14, 0),
      withFinds(toDo, 0, 14),
    ];
    const rows = async (query: string) =>
      (await getList(query)).t.map((r) => [r[0], r[5]]);
    expect(await rows("w=1")).toEqual([
      [toDo.id, 0],
      [allFound.id, 1],
      [walked.id, 3],
    ]);
    expect(await rows("")).toEqual([
      [allFound.id, 1],
      [walked.id, 3],
      [toDo.id, 0],
    ]);
  });

  it("gives another tag when the last cache of a tour is found", async () => {
    const [first, second] = tours(2) as [TourSummaryRow, TourSummaryRow];
    saved = [withFinds(second, 13, 1), first];
    const toDo = await getList("w=0");
    const both = await getList("w=1");
    saved = [withFinds(second, 14, 0), first];
    expect((await getList(`w=0&tag=${toDo.tag}`)).t).toHaveLength(1);
    expect((await getList(`w=1&tag=${both.tag}`)).t).toHaveLength(2);
  });

  it("gives 100 of 120, without the mark", async () => {
    saved = tours(120);
    const { body } = await get("w=0&n=100");
    expect(body.t).toHaveLength(100);
    expect(body).not.toHaveProperty("all");
  });

  it("stays under the size limit with long accented names, in order and without the mark", async () => {
    saved = tours(100, { name: accents(60) });
    const { t, all, bytes } = await getList("w=0&n=100");
    // Counted in characters, these would all have fitted.
    expect(JSON.stringify(t).length).toBeLessThan(bytes);
    expect(t.length).toBeLessThan(100);
    expect(t.map(([id]) => id)).toEqual(
      saved.slice(0, t.length).map((r) => r.id),
    );
    expect(all).toBeUndefined();
    // Not a tour fewer than needed.
    const next = Buffer.byteLength(`,${JSON.stringify(t[0])}`, "utf8");
    expect(bytes + next).toBeGreaterThan(Devices.DEVICE_TOUR_LIST_BYTES - 20);
  });

  it("puts the tours to walk first; walked ones fill the rest", async () => {
    saved = [...tours(60, { walks: 2, from: 101 }), ...tours(70)];
    const { t, all } = await getList("w=1&n=100");
    expect(t).toHaveLength(100);
    expect(t.map((r) => r[5])).toEqual([
      ...Array<number>(70).fill(0),
      ...Array<number>(30).fill(2),
    ]);
    // Only tours still to do count for the mark.
    expect(all).toBe(true);
  });

  it("lets no walked tour in when the size leaves out a tour to walk", async () => {
    saved = [
      ...tours(100, { name: accents(60) }),
      ...tours(1, { name: "Short", walks: 1, from: 101 }),
    ];
    const { t, all } = await getList("w=1&n=100");
    expect(t.every((r) => r[5] === 0)).toBe(true);
    expect(all).toBeUndefined();
  });

  it("without n: at most 30 per part, as before", async () => {
    saved = [...tours(40), ...tours(40, { walks: 1, from: 101 })];
    const both = await getList("w=1");
    expect(both.t.filter((r) => r[5] === 0)).toHaveLength(30);
    expect(both.t.filter((r) => r[5] === 1)).toHaveLength(30);
    expect(both.all).toBeUndefined();
    expect((await getList("w=0")).t).toHaveLength(30);
    expect((await getList("")).t).toHaveLength(30);
  });

  it("without w: no mark when newer walked tours push out a tour to walk", async () => {
    // 28 walked, then 5 to walk: the newest 30 hold only 2 of those.
    saved = [...tours(28, { walks: 1, from: 101 }), ...tours(5)];
    const cut = await getList("");
    expect(cut.t).toHaveLength(30);
    expect(cut.t.filter((r) => r[5] === 0)).toHaveLength(2);
    expect(cut.all).toBeUndefined();
    // With room for them all, the mark is there.
    expect((await getList("n=100")).all).toBe(true);
  });

  it("says that nothing is left out to someone without tours to walk", async () => {
    saved = [];
    expect(await getList("w=0")).toMatchObject({ t: [], all: true });
    saved = tours(3, { walks: 1 });
    expect(await getList("w=0&n=100")).toMatchObject({ t: [], all: true });
  });

  it("answers only 'same' to the tag it gave, also from another position", async () => {
    saved = tours(75);
    const south = await getList("w=0&n=100", "10,5");
    const north = await getList("w=0&n=100", "20,5");
    expect(north.t[0]).toEqual(south.t[74]);
    expect(north.tag).toBe(south.tag);
    const again = await get(`w=0&n=100&tag=${south.tag}`, "20,5");
    expect(again.body).toEqual(SAME);
  });

  it("gives the whole list after a change to any tour in it", async () => {
    const before = tours(5);
    saved = before;
    const { tag } = await getList("w=1");
    const changed: Record<string, TourSummaryRow[]> = {
      added: tours(6),
      renamed: before.map((r, i) => (i === 2 ? { ...r, name: "Other" } : r)),
      edited: before.map((r, i) =>
        i === 2 ? { ...r, updated_at: new Date(Date.UTC(2026, 1, 1)) } : r,
      ),
      walked: before.map((r, i) => (i === 2 ? { ...r, walk_count: 1 } : r)),
      deleted: before.slice(1),
    };
    for (const [change, rows] of Object.entries(changed)) {
      saved = rows;
      const now = await getList(`w=1&tag=${tag}`);
      expect(now.t, change).toHaveLength(rows.length);
      expect(now.tag, change).not.toBe(tag);
    }
  });

  it("gives another tag when the same tours stop being all of them", async () => {
    saved = tours(30);
    const complete = await getList("w=0");
    saved = tours(31);
    const cut = await getList(`w=0&tag=${complete.tag}`);
    expect(cut.t).toEqual(complete.t);
    expect(cut.all).toBeUndefined();
  });

  it("gives the whole list for an unknown, odd or too long tag", async () => {
    saved = tours(2);
    const { tag } = await getList("w=0");
    for (const odd of [
      "tag=",
      "tag=AAAAAAAAAAAAAAAAAAAAAA",
      `tag=${tag.slice(1)}`,
      `tag=${"x".repeat(5000)}`,
      "tag=%00%F0%9F%98%80",
      `tag=${tag}&tag=${tag}`,
      `tag[a]=${tag}`,
    ])
      expect((await getList(`w=0&${odd}`)).t, odd).toHaveLength(2);
  });
});
