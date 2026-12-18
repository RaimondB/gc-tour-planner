// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { ForbiddenException, type INestApplication } from "@nestjs/common";
import { ThrottlerModule } from "@nestjs/throttler";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TurnstileService } from "../auth/turnstile.service.js";
import { RegionRequestsController } from "./region-requests.controller.js";
import { RegionRequestsService } from "./region-requests.service.js";

/**
 * The public region-request routes over HTTP (FR-R2): input checked before
 * anything is stored, the captcha in front of the store, an hourly cap per
 * client address, and a cacheable coverage map.
 */
describe("region requests over HTTP", () => {
  let app: INestApplication;
  const stored: unknown[] = [];
  let captchaOk = true;
  const body = {
    email: "walker@example.org",
    consent: true,
    lat: 50.9,
    lon: 4.4,
    radiusKm: 20,
  };

  // A fresh app per test: the hourly cap counts every attempt, failed ones too.
  beforeEach(async () => {
    stored.length = 0;
    captchaOk = true;
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: "default", ttl: 60_000, limit: 1000 }],
        }),
      ],
      controllers: [RegionRequestsController],
      providers: [
        {
          provide: RegionRequestsService,
          useValue: {
            coverage: async () => ({ regions: [], demand: [] }),
            request: async (input: unknown) => {
              stored.push(input);
              return { withdrawToken: "t" };
            },
            withdraw: async () => undefined,
          },
        },
        {
          provide: TurnstileService,
          useValue: {
            verify: async () => {
              if (!captchaOk) throw new ForbiddenException("Captcha failed");
            },
          },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => app.close());

  it("refuses a circle more than 100 km across, a missing email or consent (400)", async () => {
    const http = request(app.getHttpServer());
    for (const bad of [
      { ...body, radiusKm: 60 },
      { ...body, email: undefined },
      { ...body, consent: false },
    ]) {
      await http.post("/region-requests").send(bad).expect(400);
    }
    expect(stored).toHaveLength(0);
  });

  it("stores nothing when the captcha fails", async () => {
    captchaOk = false;
    await request(app.getHttpServer())
      .post("/region-requests")
      .send(body)
      .expect(403);
    expect(stored).toHaveLength(0);
  });

  it("serves the coverage map cacheable for 5 minutes", async () => {
    const res = await request(app.getHttpServer()).get("/coverage").expect(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
  });

  it("takes 5 requests an hour from one address, failed ones included, then 429", async () => {
    const http = request(app.getHttpServer());
    await http
      .post("/region-requests")
      .send({ ...body, radiusKm: 60 })
      .expect(400);
    for (let i = 0; i < 4; i++) {
      await http.post("/region-requests").send(body).expect(201);
    }
    await http.post("/region-requests").send(body).expect(429);
    expect(stored).toHaveLength(4);
  });
});
