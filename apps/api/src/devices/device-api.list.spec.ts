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
 * The tour list's `n` and `X-GCTP-Near` over HTTP (FR-D2.5): what reaches the
 * service, and what is refused. The ordering itself is covered against
 * PostGIS in devices.integration.spec.ts.
 */
describe("device tour list: count and rough position", () => {
  let app: INestApplication;
  let calls: unknown[][] = [];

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
            list: async (...args: unknown[]) => {
              calls.push(args);
              return { v: 1, t: [] };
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

  const list = (path: string) => request(app.getHttpServer()).get(path);

  it("passes the count and the position, rounded to ~1 km", async () => {
    await list("/device/v1/tours?w=0&n=20")
      .set("X-GCTP-Near", "48.85837,2.29448")
      .expect(200);
    expect(calls).toEqual([
      ["user-1", "open", { max: 20, near: [48.86, 2.29] }],
    ]);
  });

  it("without them: the full list, newest first", async () => {
    await list("/device/v1/tours?w=1").expect(200);
    expect(calls).toEqual([["user-1", "both", { max: undefined, near: null }]]);
  });

  it("refuses a count out of range and a malformed position", async () => {
    await list("/device/v1/tours?n=0").expect(400);
    await list("/device/v1/tours?n=31").expect(400);
    await list("/device/v1/tours").set("X-GCTP-Near", "here").expect(400);
    expect(calls).toEqual([]);
  });
});
