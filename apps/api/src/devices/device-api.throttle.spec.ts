// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ExecutionContext, INestApplication } from "@nestjs/common";
import { ThrottlerModule } from "@nestjs/throttler";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GarminService } from "../garmin/garmin.service.js";
import { DeviceApiController, DEVICE_LIMITS } from "./device-api.controller.js";
import { DeviceAuthGuard } from "./device-auth.guard.js";
import { DeviceToursService } from "./device-tours.service.js";

/**
 * Per-device rate limits on the device API (FR-D2/FR-D3): a paired device —
 * or a leaked token, or an app stuck in a loop — can't hammer the tour list,
 * the course service or the walk sync (which asks Garmin with the user's key).
 * Counted per device token, so one device can't use up another's.
 */
describe("device API rate limits", () => {
  let app: INestApplication;
  const COURSE =
    "/device/v1/tours/00000000-0000-4000-8000-000000000001/course.fit";

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: "default", ttl: 60_000, limit: 60 }],
        }),
      ],
      controllers: [DeviceApiController],
      providers: [
        {
          provide: DeviceToursService,
          useValue: {
            list: async () => ({ v: 1, t: [] }),
            courseFit: async () => Buffer.from([1]),
            cachesGpx: async () => "<gpx/>",
            cachePlaces: async () => ({ v: 1, r: 1, c: [] }),
          },
        },
        {
          provide: GarminService,
          useValue: { syncFromDevice: async () => ({ s: "ok", n: 0, l: 0 }) },
        },
      ],
    })
      // The bearer is the device here: the real guard resolves it to a token id.
      .overrideGuard(DeviceAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          const req = ctx.switchToHttp().getRequest();
          req.deviceActor = {
            tokenId: req.headers.authorization,
            userId: "user-1",
            scopes: ["device:tours:read", "device:walks:sync"],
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

  async function hits(send: () => request.Test, n: number): Promise<number[]> {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await send()).status);
    return out;
  }

  it("limits the tour list per device, not across devices", async () => {
    const list = (who: string) =>
      request(app.getHttpServer())
        .get("/device/v1/tours")
        .set("authorization", who);
    const a = await hits(() => list("device-a"), DEVICE_LIMITS.tours + 1);
    expect(a.slice(0, -1).every((s) => s === 200)).toBe(true);
    expect(a.at(-1)).toBe(429);
    expect((await list("device-b")).status).toBe(200);
  });

  it("limits course downloads per device", async () => {
    const get = () =>
      request(app.getHttpServer()).get(COURSE).set("authorization", "device-c");
    const s = await hits(get, DEVICE_LIMITS.courses + 1);
    expect(s.slice(0, -1).every((x) => x === 200)).toBe(true);
    expect(s.at(-1)).toBe(429);
  });

  it("limits cache files per device", async () => {
    const get = () =>
      request(app.getHttpServer())
        .get(COURSE.replace("course.fit", "caches.gpx"))
        .set("authorization", "device-e");
    const s = await hits(get, DEVICE_LIMITS.caches + 1);
    expect(s.slice(0, -1).every((x) => x === 200)).toBe(true);
    expect(s.at(-1)).toBe(429);
  });

  it("limits the places of the caches per device", async () => {
    const get = () =>
      request(app.getHttpServer())
        .get(COURSE.replace("course.fit", "places"))
        .set("authorization", "device-f");
    const s = await hits(get, DEVICE_LIMITS.places + 1);
    expect(s.slice(0, -1).every((x) => x === 200)).toBe(true);
    expect(s.at(-1)).toBe(429);
  });

  it("limits walk syncs per device", async () => {
    const sync = () =>
      request(app.getHttpServer())
        .post("/device/v1/walks/sync")
        .set("authorization", "device-d")
        .send({});
    const s = await hits(sync, DEVICE_LIMITS.syncs + 1);
    expect(s.slice(0, -1).every((x) => x === 200)).toBe(true);
    expect(s.at(-1)).toBe(429);
  });
});
