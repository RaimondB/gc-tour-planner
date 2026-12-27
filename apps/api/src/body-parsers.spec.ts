// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_OPTIONS, useBodyParsers } from "./body-parsers.js";

// A real controller, decorated by hand: spec files get no decorator syntax.
class EchoController {
  echo(body: unknown): unknown {
    return { body };
  }
  walk(body: { fixes?: unknown[] } | undefined): unknown {
    return { fixes: body?.fixes?.length ?? null };
  }
}
const route = (name: "echo" | "walk", path: string) => {
  const proto = EchoController.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, name)!;
  Body()(proto, name, 0);
  Post(path)(proto, name, desc);
  HttpCode(200)(proto, name, desc);
};
route("echo", "echo");
route("walk", "internal/garmin/walks");
Controller()(EchoController);

describe("body parsers (main.ts)", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [EchoController],
    }).compile();
    app = mod.createNestApplication<NestExpressApplication>(APP_OPTIONS);
    useBodyParsers(app);
    await app.init();
  });
  afterAll(() => app.close());

  it("parses JSON on every other route", async () => {
    const res = await request(app.getHttpServer())
      .post("/echo")
      .send({ version: "2026-12-14" });
    expect(res.body).toEqual({ body: { version: "2026-12-14" } });
  });

  it("doesn't read a form", async () => {
    const res = await request(app.getHttpServer())
      .post("/echo")
      .type("form")
      .send({ version: "2026-12-14" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
  });

  it("hands over a WebP picture as it is", async () => {
    const res = await request(app.getHttpServer())
      .post("/echo")
      .type("image/webp")
      .send(Buffer.from("RIFF"));
    expect(res.body).toEqual({
      body: { type: "Buffer", data: [...Buffer.from("RIFF")] },
    });
  });

  it("takes a large pushed walk on the Garmin route only", async () => {
    const fixes = Array.from({ length: 30_000 }, (_, i) => [
      1_700_000_000_000 + i * 1000,
      5.123456,
      52.123456,
    ]);
    const big = { fixes };
    expect(JSON.stringify(big).length).toBeGreaterThan(500_000);

    const walk = await request(app.getHttpServer())
      .post("/internal/garmin/walks")
      .send(big);
    expect(walk.body).toEqual({ fixes: 30_000 });

    const other = await request(app.getHttpServer()).post("/echo").send(big);
    expect(other.status).toBe(413);
  });
});
