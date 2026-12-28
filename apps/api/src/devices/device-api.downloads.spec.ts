// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ExecutionContext, INestApplication } from "@nestjs/common";
import { ThrottlerModule } from "@nestjs/throttler";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GarminService } from "../garmin/garmin.service.js";
import { DeviceApiController } from "./device-api.controller.js";
import { DeviceAuthGuard } from "./device-auth.guard.js";
import { DeviceToursService } from "./device-tours.service.js";

/**
 * A tour's files over HTTP: what of the request reaches the service, and the
 * content type and file name a device sees. For the cache file (FR-D2.6) and
 * the course (FR-D2.2). The content itself is covered in cache-gpx.spec.ts,
 * device-tours.service.spec.ts and against PostGIS in
 * devices.integration.spec.ts.
 */
describe("device downloads: options, type and name", () => {
  let app: INestApplication;
  let calls: unknown[][] = [];
  const TOUR = "00000000-0000-4000-8000-000000000001";

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: "default", ttl: 60_000, limit: 1000 }],
        }),
      ],
      controllers: [DeviceApiController],
      providers: [
        {
          provide: DeviceToursService,
          useValue: {
            cachesGpx: async (...args: unknown[]) => {
              calls.push(args);
              return "<gpx/>";
            },
            courseFit: async (...args: unknown[]) => {
              calls.push(args);
              return Buffer.from(`course ${String(args[2])}`);
            },
            cachePlaces: async (...args: unknown[]) => {
              calls.push(args);
              return { v: 1, r: 7, c: [51.9, 5.9, null, null] };
            },
          },
        },
        { provide: GarminService, useValue: {} },
      ],
    })
      .overrideGuard(DeviceAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest().deviceActor = {
            tokenId: "t",
            userId: "user-1",
            scopes: ["device:tours:read"],
          };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    calls = [];
  });

  const get = (path: string) => request(app.getHttpServer()).get(path);

  it("answers GPX with a file name per tour and part", async () => {
    const res = await get(`/device/v1/tours/${TOUR}/caches.gpx?p=1`).expect(
      200,
    );
    expect(res.headers["content-type"]).toBe(
      "application/gpx+xml; charset=utf-8",
    );
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="gctp-tour-${TOUR}-1.gpx"`,
    );
    expect(res.text).toBe("<gpx/>");
    expect(calls).toEqual([["user-1", TOUR, 1, true]]);
  });

  it("asks for part 0 without p, and with hints unless h=0", async () => {
    await get(`/device/v1/tours/${TOUR}/caches.gpx`).expect(200);
    await get(`/device/v1/tours/${TOUR}/caches.gpx?h=0`).expect(200);
    await get(`/device/v1/tours/${TOUR}/caches.gpx?h=1`).expect(200);
    expect(calls).toEqual([
      ["user-1", TOUR, 0, true],
      ["user-1", TOUR, 0, false],
      ["user-1", TOUR, 0, true],
    ]);
  });

  it("refuses a malformed part, hints switch or tour id", async () => {
    await get(`/device/v1/tours/${TOUR}/caches.gpx?p=-1`).expect(400);
    await get(`/device/v1/tours/${TOUR}/caches.gpx?p=x`).expect(400);
    await get(`/device/v1/tours/${TOUR}/caches.gpx?p=1.5`).expect(400);
    await get(`/device/v1/tours/${TOUR}/caches.gpx?h=no`).expect(400);
    await get("/device/v1/tours/nope/caches.gpx").expect(400);
    expect(calls).toEqual([]);
  });

  it("answers the places of the caches as JSON, and refuses a malformed tour id", async () => {
    const res = await get(`/device/v1/tours/${TOUR}/places`).expect(200);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(res.body).toEqual({ v: 1, r: 7, c: [51.9, 5.9, null, null] });
    await get("/device/v1/tours/nope/places").expect(400);
    expect(calls).toEqual([["user-1", TOUR]]);
  });

  it("answers a course with its course points at the caches unless c says otherwise", async () => {
    const res = await get(`/device/v1/tours/${TOUR}/course.fit`).expect(200);
    expect(res.headers["content-type"]).toBe("application/vnd.ant.fit");
    await get(`/device/v1/tours/${TOUR}/course.fit?c=1`).expect(200);
    await get(`/device/v1/tours/${TOUR}/course.fit?c=0`).expect(200);
    await get(`/device/v1/tours/${TOUR}/course.fit?c=2`).expect(200);
    expect(calls).toEqual([
      ["user-1", TOUR, "at-cache"],
      ["user-1", TOUR, "at-cache"],
      ["user-1", TOUR, "none"],
      ["user-1", TOUR, "on-path"],
    ]);
  });

  it("refuses any other value for c, so a device never gets a form it didn't ask for", async () => {
    for (const query of ["c=3", "c=no", "c=", "c=0&c=1"])
      await get(`/device/v1/tours/${TOUR}/course.fit?${query}`).expect(400);
    expect(calls).toEqual([]);
  });

  it("never answers 'not modified' for another form of a course", async () => {
    const full = `/device/v1/tours/${TOUR}/course.fit`;
    const lineOnly = `${full}?c=0`;
    const onPath = `${full}?c=2`;
    for (const [held, other] of [
      [full, lineOnly],
      [lineOnly, full],
      [full, onPath],
      [onPath, full],
    ] as const) {
      const tag = (await get(held).expect(200)).headers.etag as string;
      expect(tag).toBeTruthy();
      await get(held).set("If-None-Match", tag).expect(304);
      await get(other).set("If-None-Match", tag).expect(200);
    }
  });
});
