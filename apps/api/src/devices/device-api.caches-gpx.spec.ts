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
 * The cache file over HTTP (FR-D2.6): the part that reaches the service, the
 * content type a device stores as GPX, and the file name it may keep. The
 * content itself is covered in cache-gpx.spec.ts and against PostGIS in
 * devices.integration.spec.ts.
 */
describe("device cache file: part, type and name", () => {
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
});
