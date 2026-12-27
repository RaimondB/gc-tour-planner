// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Google sign-in finishes in the browser that started it, and sign-in and
// sign-up accept only JSON (FR-P4, ADR-0021 §3 and §5). Over HTTP, against real
// PostGIS and Valkey, with the body parsers of main.ts; only the exchange with
// Google is replaced.

import { Logger, UnauthorizedException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import cookieParser from "cookie-parser";
import request from "supertest";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AUTH_CONFIG, type AuthConfig } from "../../src/auth/auth.config.js";
import { AuthModule } from "../../src/auth/auth.module.js";
import { GoogleOAuthService } from "../../src/auth/google-oauth.service.js";
import { SessionService } from "../../src/auth/session.service.js";
import { ValkeyModule } from "../../src/auth/valkey.module.js";
import { VALKEY } from "../../src/auth/valkey.tokens.js";
import { APP_OPTIONS, useBodyParsers } from "../../src/body-parsers.js";
import { DatabaseModule } from "../../src/database/database.module.js";
import { KYSELY } from "../../src/database/database.tokens.js";
import { DevicePairingController } from "../../src/devices/device-pairing.controller.js";
import { DevicePairingService } from "../../src/devices/device-pairing.service.js";
import { RegionRequestsController } from "../../src/region-requests/region-requests.controller.js";
import { RegionRequestsService } from "../../src/region-requests/region-requests.service.js";
import {
  cookiesOf,
  GOOGLE_ENV,
  googleConfirmsTheCode,
  type RoundTrip,
  startGoogle,
} from "./google-round-trip.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const PASSWORD = "first-passphrase-41";

describe("sign-in requests (PostGIS + Valkey via Testcontainers)", () => {
  let pg: PostgresFixture;
  let valkey: StartedTestContainer;
  let app: NestExpressApplication;
  const env = { ...process.env };
  let n = 0;
  const newEmail = () => `person${++n}@example.com`;

  beforeAll(async () => {
    [pg, valkey] = await Promise.all([
      startPostgres(),
      new GenericContainer("valkey/valkey:8").withExposedPorts(6379).start(),
    ]);
    Object.assign(process.env, GOOGLE_ENV, {
      DATABASE_URL: pg.url,
      VALKEY_URL: `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`,
    });
    delete process.env.AUTH_DEV_BYPASS;
    delete process.env.OAUTH_POST_LOGIN_REDIRECT;

    const ref = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ThrottlerModule.forRoot([{ limit: 1000, ttl: 60_000 }]),
        DatabaseModule,
        ValkeyModule,
        AuthModule,
      ],
      // The other public routes that take a body, without what is behind them.
      controllers: [DevicePairingController, RegionRequestsController],
      providers: [
        { provide: DevicePairingService, useValue: { start: () => ({}) } },
        { provide: RegionRequestsService, useValue: {} },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = ref.createNestApplication<NestExpressApplication>({
      ...APP_OPTIONS,
      logger: false,
    });
    app.use(cookieParser());
    useBodyParsers(app);
    googleConfirmsTheCode(app);
    await app.listen(0, "127.0.0.1");
  }, 180_000);

  afterAll(async () => {
    await app?.get(KYSELY).destroy();
    app?.get(VALKEY).disconnect();
    await app?.close();
    await valkey?.stop();
    await stopPostgres(pg);
    process.env = env;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const http = () => request(app.getHttpServer());

  const register = (email: string) =>
    http()
      .post("/auth/register")
      .send({ email, password: PASSWORD, displayName: "Person" })
      .expect(201);

  /** Whose session these cookies hold; null for nobody's. */
  async function signedInAs(cookie: string): Promise<string | null> {
    const res = await http().get("/auth/me").set("Cookie", cookie);
    return res.status === 200 ? (res.body.email as string) : null;
  }

  /** Google sends a browser back with this query. */
  const comeBack = (query: object, cookie = "") =>
    http().get("/auth/google/callback").query(query).set("Cookie", cookie);

  /** Back at the sign-in page, without a session. */
  function expectRefused(res: request.Response): void {
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login?google=failed");
    expect(cookiesOf(res)).not.toMatch(/(sid|csrf)=/);
  }

  // ---- Google sign-in --------------------------------------------------------

  it("finishes in the browser that started it", async () => {
    const email = newEmail();
    const mine = await startGoogle(app);
    const res = await comeBack({ code: email, state: mine.state }, mine.cookie);
    expect(await signedInAs(cookiesOf(res))).toBe(email);
  });

  it("gives no session in another browser", async () => {
    const mine = await startGoogle(app);
    const other = await startGoogle(app);
    const res = await comeBack(
      { code: newEmail(), state: mine.state },
      other.cookie,
    );
    expect(await signedInAs(cookiesOf(res))).toBeNull();
    expectRefused(res);
  });

  it("keeps the state in a cookie of its own, for ten minutes", async () => {
    const cfg = app.get<AuthConfig>(AUTH_CONFIG);
    const plain = { ...cfg };
    Object.assign(cfg, { cookieSecure: true, cookieDomain: "app.test" });
    try {
      const res = await http().get("/auth/google").expect(302);
      const state = new URL(res.headers.location!).searchParams.get("state")!;
      expect(Buffer.from(state, "base64url")).toHaveLength(32);
      const cookies = res.headers["set-cookie"] as unknown as string[];
      expect(cookies).toHaveLength(1);
      const [pair, ...attributes] = cookies[0]!.split("; ");
      expect(pair).toBe(`google_state=${state}`);
      expect(attributes.filter((a) => !a.startsWith("Expires="))).toEqual([
        "Max-Age=600",
        "Domain=app.test",
        "Path=/",
        "HttpOnly",
        "Secure",
        "SameSite=Lax",
      ]);
    } finally {
      Object.assign(cfg, plain);
    }
    expect((await startGoogle(app)).state).not.toBe(
      (await startGoogle(app)).state,
    );
  });

  it("sets no cookie when Google sign-in isn't configured", async () => {
    const cfg = app.get<AuthConfig>(AUTH_CONFIG);
    const { google } = cfg;
    cfg.google = null;
    try {
      const res = await http().get("/auth/google").expect(503);
      expect(res.headers["set-cookie"]).toBeUndefined();
    } finally {
      cfg.google = google;
    }
  });

  // After ten minutes the browser no longer sends the cookie: the first case.
  it.each<[string, (trip: RoundTrip) => [query: object, cookie: string]]>([
    ["no cookie", ({ state }) => [{ state }, ""]],
    ["no state in the link", ({ cookie }) => [{}, cookie]],
    ["an empty state on both sides", () => [{ state: "" }, "google_state="]],
    ["neither", () => [{}, ""]],
    ["another state", ({ cookie }) => [{ state: "x".repeat(43) }, cookie]],
    ["part of the state", (t) => [{ state: t.state.slice(1) }, t.cookie]],
    ["the state twice", (t) => [{ state: [t.state, t.state] }, t.cookie]],
    ["a cookie that isn't text", () => [{ state: "1" }, "google_state=j:1"]],
    [
      "a cookie with a list",
      ({ state }) => [
        { state: [state] },
        `google_state=${encodeURIComponent(`j:["${state}"]`)}`,
      ],
    ],
  ])("is refused with %s, before Google is asked", async (_, how) => {
    const exchange = vi.spyOn(app.get(GoogleOAuthService), "exchangeCode");
    const [query, cookie] = how(await startGoogle(app));
    const res = await comeBack({ code: newEmail(), ...query }, cookie);
    expectRefused(res);
    expect(exchange).not.toHaveBeenCalled();
    // The cookie stays: another tab may still be at Google.
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it.each([
    ["cancelled at Google", { error: "access_denied" }],
    ["back with the code twice", { code: ["a@example.com", "b@example.com"] }],
  ])("is refused when %s", async (_, query) => {
    vi.spyOn(app.get(GoogleOAuthService), "exchangeCode").mockImplementation(
      async (code) => {
        expect(code).toBeUndefined();
        throw new UnauthorizedException("Missing authorization code");
      },
    );
    const { state, cookie } = await startGoogle(app);
    expectRefused(await comeBack({ ...query, state }, cookie));
  });

  it("leaves the session of someone who is signed in alone", async () => {
    const email = newEmail();
    const mine = cookiesOf(await register(email));
    const { state } = await startGoogle(app);
    expectRefused(await comeBack({ code: newEmail(), state }, mine));

    // Also when it goes wrong only after the check.
    const again = await startGoogle(app);
    vi.spyOn(app.get(GoogleOAuthService), "exchangeCode").mockRejectedValueOnce(
      new Error("no connection"),
    );
    expectRefused(
      await comeBack(
        { code: newEmail(), state: again.state },
        `${mine}; ${again.cookie}`,
      ),
    );
    expect(await signedInAs(mine)).toBe(email);
  });

  it("works in the newest of two tabs", async () => {
    const email = newEmail();
    const older = await startGoogle(app);
    const newest = await startGoogle(app); // its cookie replaces the older one
    expectRefused(
      await comeBack({ code: email, state: older.state }, newest.cookie),
    );
    const res = await comeBack(
      { code: email, state: newest.state },
      newest.cookie,
    );
    expect(await signedInAs(cookiesOf(res))).toBe(email);
  });

  it("works once: the cookie is gone, and the session stays", async () => {
    const email = newEmail();
    const { state, cookie } = await startGoogle(app);
    const first = await comeBack({ code: email, state }, cookie);
    expect(first.headers.location).toBe("/");
    expect(String(first.headers["set-cookie"])).toMatch(
      /google_state=; Path=\/; Expires=Thu, 01 Jan 1970/,
    );
    const now = cookiesOf(first);
    expectRefused(await comeBack({ code: email, state }, now));
    expect(await signedInAs(now)).toBe(email);
  });

  it("goes back to the sign-in page of the configured site", async () => {
    const cfg = app.get<AuthConfig>(AUTH_CONFIG);
    const before = cfg.postLoginRedirect;
    cfg.postLoginRedirect = "https://app.example.com/tours?a=1#map";
    try {
      const res = await comeBack({}).expect(302);
      expect(res.headers.location).toBe(
        "https://app.example.com/login?google=failed",
      );
    } finally {
      cfg.postLoginRedirect = before;
    }
  });

  it("logs a refusal as a warning and a fault as an error, without code or state", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockReturnValue();
    const error = vi.spyOn(Logger.prototype, "error").mockReturnValue();
    const code = "secret-code@example.com";
    const { state, cookie } = await startGoogle(app);

    expectRefused(await comeBack({ code, state }));
    expect(warn).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();

    vi.spyOn(app.get(SessionService), "create").mockRejectedValueOnce(
      new Error("valkey went away"),
    );
    expectRefused(await comeBack({ code, state }, cookie));
    expect(warn).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();

    const logged = JSON.stringify([warn.mock.calls, error.mock.calls]);
    expect(logged).toContain("valkey went away");
    expect(logged).not.toContain(state);
    expect(logged).not.toContain(code);
  });

  // ---- sign-in and sign-up ---------------------------------------------------

  it("signs in with JSON", async () => {
    const email = newEmail();
    await register(email);
    const res = await http()
      .post("/auth/login")
      .send({ email, password: PASSWORD })
      .expect(200);
    expect(await signedInAs(cookiesOf(res))).toBe(email);
  });

  it.each(["/auth/login", "/auth/register"])(
    "%s refuses JSON that is sent as plain text",
    async (path) => {
      const email = newEmail();
      if (path === "/auth/login") await register(email);
      const res = await http()
        .post(path)
        .type("text/plain")
        .send(JSON.stringify({ email, password: PASSWORD, displayName: "P" }));
      expect(res.status).toBe(400);
      expect(res.headers["set-cookie"]).toBeUndefined();
    },
  );

  // Every public POST. Pairing has no required fields, so it just starts.
  it.each([
    ["/auth/login", 400],
    ["/auth/register", 400],
    ["/device/v1/token", 400],
    ["/region-requests", 400],
    ["/device/v1/pair", 200],
  ])("%s answers without a body (%i)", async (path, status) => {
    await http().post(path).expect(status);
  });

  it.each(["/auth/login", "/auth/register"])(
    "%s refuses a form with the right fields",
    async (path) => {
      const email = newEmail();
      if (path === "/auth/login") await register(email);
      const fields = { email, password: PASSWORD, displayName: "Person" };
      const urlencoded = await http().post(path).type("form").send(fields);
      const multipart = await http().post(path).field(fields);
      for (const res of [urlencoded, multipart]) {
        expect(res.status).toBe(400);
        expect(res.headers["set-cookie"]).toBeUndefined();
      }
    },
  );
});
