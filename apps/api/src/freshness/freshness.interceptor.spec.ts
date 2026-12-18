// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Controller, Get, UseInterceptors } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FreshnessInterceptor } from "./freshness.interceptor.js";
import { FreshnessRepository } from "./freshness.repository.js";

let version = "v1";
let built = 0;

// A real controller, decorated by hand: spec files get no decorator syntax.
class ListController {
  list(): unknown {
    built += 1;
    return [{ name: "Forest loop", version }];
  }
}
{
  const proto = ListController.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, "list")!;
  Get("tours")(proto, "list", desc);
  UseInterceptors(FreshnessInterceptor)(proto, "list", desc);
  Controller()(ListController);
}

describe("freshness check (ADR-0053)", () => {
  let app: NestExpressApplication;
  let signedIn = true;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [ListController],
      providers: [
        FreshnessInterceptor,
        {
          provide: FreshnessRepository,
          useValue: { version: () => Promise.resolve(version) },
        },
      ],
    }).compile();
    app = mod.createNestApplication<NestExpressApplication>();
    app.use(
      (req: { user?: { id: string } }, _res: unknown, next: () => void) => {
        if (signedIn) req.user = { id: "user-1" };
        next();
      },
    );
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    version = "v1";
    built = 0;
    signedIn = true;
  });

  it("answers 304 without building the read while nothing changed", async () => {
    const first = await request(app.getHttpServer()).get("/tours");
    expect(first.status).toBe(200);
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    const tag = first.headers.etag as string;
    expect(tag).toMatch(/^W\/"[\w-]{22}"$/);

    const again = await request(app.getHttpServer())
      .get("/tours")
      .set("If-None-Match", tag);
    expect(again.status).toBe(304);
    expect(again.text).toBe("");
    expect(built).toBe(1);
  });

  it("sends the new data, with a new tag, once something changed", async () => {
    const first = await request(app.getHttpServer()).get("/tours");
    version = "v2";
    const after = await request(app.getHttpServer())
      .get("/tours")
      .set("If-None-Match", first.headers.etag as string);
    expect(after.status).toBe(200);
    expect(after.body).toEqual([{ name: "Forest loop", version: "v2" }]);
    expect(after.headers.etag).not.toBe(first.headers.etag);
  });

  it("a reload that asks for no cache gets the full answer", async () => {
    const first = await request(app.getHttpServer()).get("/tours");
    const hard = await request(app.getHttpServer())
      .get("/tours")
      .set("If-None-Match", first.headers.etag as string)
      .set("Cache-Control", "no-cache");
    expect(hard.status).toBe(200);
    expect(hard.body).toHaveLength(1);
  });

  it("leaves a request without a user alone", async () => {
    signedIn = false;
    const res = await request(app.getHttpServer()).get("/tours");
    expect(res.status).toBe(200);
    expect(res.headers.etag).not.toMatch(/^W\/"[\w-]{22}"$/);
  });
});
