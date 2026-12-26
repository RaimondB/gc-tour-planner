// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Using the app renews a session; without use it ends after 30 days, and in any
// case 180 days after the sign-in (FR-P7, ADR-0021). The cookies are set once.
// Over HTTP, against real PostGIS and Valkey; time passes by changing what
// Valkey holds.

import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import cookieParser from "cookie-parser";
import type { Redis } from "ioredis";
import request from "supertest";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AUTH_CONFIG, type AuthConfig } from "../../src/auth/auth.config.js";
import { AuthModule } from "../../src/auth/auth.module.js";
import { GoogleOAuthService } from "../../src/auth/google-oauth.service.js";
import { SessionService } from "../../src/auth/session.service.js";
import { ValkeyModule } from "../../src/auth/valkey.module.js";
import { VALKEY } from "../../src/auth/valkey.tokens.js";
import { DatabaseModule } from "../../src/database/database.module.js";
import { KYSELY } from "../../src/database/database.tokens.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const PASSWORD = "first-passphrase-41";
const DAY = 24 * 60 * 60;

/** A signed-in browser: its cookies, and the session's key in Valkey. */
interface Login {
  cookie: string;
  csrf: string;
  key: string;
}

describe("session lifetime (PostGIS + Valkey via Testcontainers)", () => {
  let pg: PostgresFixture;
  let container: StartedTestContainer;
  let app: INestApplication;
  let valkey: Redis;
  const env = { ...process.env };
  let n = 0;
  const newEmail = () => `person${++n}@example.com`;

  beforeAll(async () => {
    [pg, container] = await Promise.all([
      startPostgres(),
      new GenericContainer("valkey/valkey:8").withExposedPorts(6379).start(),
    ]);
    process.env.DATABASE_URL = pg.url;
    process.env.VALKEY_URL = `redis://${container.getHost()}:${container.getMappedPort(6379)}`;
    delete process.env.AUTH_DEV_BYPASS;

    const ref = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ThrottlerModule.forRoot([{ limit: 1000, ttl: 60_000 }]),
        DatabaseModule,
        ValkeyModule,
        AuthModule,
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideProvider(GoogleOAuthService)
      .useValue({
        verifyState: async () => undefined,
        // The test's authorization code is the address Google confirms.
        exchangeCode: async (code: string) => ({
          sub: `google-${code}`,
          email: code,
          emailVerified: true,
          name: "Person",
        }),
      })
      .compile();
    app = ref.createNestApplication({ logger: false });
    app.use(cookieParser());
    await app.listen(0, "127.0.0.1");
    valkey = app.get(VALKEY);
  }, 180_000);

  afterAll(async () => {
    await app?.get(KYSELY).destroy();
    valkey?.disconnect();
    await app?.close();
    await container?.stop();
    await stopPostgres(pg);
    process.env = env;
  });

  const http = () => request(app.getHttpServer());

  /** The cookies an answer sets: name → value and lifetime in seconds. */
  function cookiesOf(res: request.Response) {
    const set = (res.headers["set-cookie"] ?? []) as unknown as string[];
    return new Map(
      set.map((line) => {
        const [pair, ...rest] = line.split("; ");
        const [name, value] = pair!.split("=") as [string, string];
        const age = rest.find((a) => a.startsWith("Max-Age="));
        return [name, { value, seconds: Number(age?.slice(8)) }] as const;
      }),
    );
  }

  function loginFrom(res: request.Response): Login {
    const set = cookiesOf(res);
    const sid = set.get("sid")?.value;
    const csrf = set.get("csrf")?.value;
    if (!sid || !csrf) throw new Error(`no session: ${res.status} ${res.text}`);
    return {
      cookie: `sid=${sid}; csrf=${csrf}`,
      csrf,
      key: `sess:${decodeURIComponent(sid)}`,
    };
  }

  const registerRequest = (email: string) =>
    http()
      .post("/auth/register")
      .send({ email, password: PASSWORD, displayName: "Person" });
  const register = async (email = newEmail()) =>
    loginFrom(await registerRequest(email).expect(201));
  const get = (path: string, login: Login) =>
    http().get(path).set("Cookie", login.cookie);

  /** As if the sign-in was `days` ago and the last use `idle` days ago. */
  async function aged(login: Login, days: number, idle = 0): Promise<void> {
    const data = JSON.parse((await valkey.get(login.key))!);
    data.iat -= days * DAY;
    await valkey.set(
      login.key,
      JSON.stringify(data),
      "EX",
      Math.max(1, (30 - idle) * DAY),
    );
  }

  const near = (seconds: number, days: number) =>
    Math.abs(seconds - days * DAY) <= 60;

  // ---- renewing --------------------------------------------------------------

  it("starts with 30 days, in cookies that stay for the maximum", async () => {
    const res = await registerRequest(newEmail()).expect(201);
    const set = cookiesOf(res);
    expect(near(set.get("sid")!.seconds, 180)).toBe(true);
    expect(near(set.get("csrf")!.seconds, 180)).toBe(true);
    expect(near(await valkey.ttl(loginFrom(res).key), 30)).toBe(true);
  });

  // An answer that arrives late can't replace the cookies of a newer sign-in.
  it.each(["/auth/me", "/auth/me/", "/auth/profile"])(
    "used on day 29, it has 30 days again, and the answer sets no cookie (%s)",
    async (path) => {
      const login = await register();
      await aged(login, 29, 29);
      const res = await get(path, login).expect(200);
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(near(await valkey.ttl(login.key), 30)).toBe(true);
    },
  );

  // ---- ending ----------------------------------------------------------------

  it("close to the maximum it gets only what is left", async () => {
    const login = await register();
    await aged(login, 175);
    await get("/auth/me", login).expect(200);
    expect(near(await valkey.ttl(login.key), 5)).toBe(true);
  });

  it("after 180 days it is over, however much it was used", async () => {
    const login = await register();
    await aged(login, 181);
    const res = await get("/auth/me", login).expect(401);
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(await valkey.exists(login.key)).toBe(0);
  });

  // The browser tests sign up with the dev bypass on (ADR-0021, decision 4).
  it("lasts as long with the dev bypass on; after it, the dev user is next", async () => {
    const email = newEmail();
    const login = await register(email);
    const cfg = app.get<AuthConfig>(AUTH_CONFIG);
    cfg.devBypass = true;
    try {
      await aged(login, 29, 29);
      const used = await get("/auth/me", login).expect(200);
      expect(used.body.email).toBe(email);
      expect(used.headers["set-cookie"]).toBeUndefined();
      expect(near(await valkey.ttl(login.key), 30)).toBe(true);

      await aged(login, 181 - 29);
      const after = await get("/auth/me", login).expect(200);
      expect(after.body.email).toBe("dev@gctp.local");
      expect(await valkey.exists(login.key)).toBe(0);
    } finally {
      cfg.devBypass = false;
    }
  });

  // ---- one session per browser -----------------------------------------------

  it.each([
    ["signing in", 200],
    ["signing up", 201],
    ["coming back from Google", 302],
  ])("%s ends the session this browser had", async (how, status) => {
    const other = newEmail();
    if (how === "signing in") await register(other);
    const elsewhere = await register();
    const before = await register();

    const next =
      how === "signing in"
        ? http().post("/auth/login").send({ email: other, password: PASSWORD })
        : how === "signing up"
          ? registerRequest(other)
          : http()
              .get("/auth/google/callback")
              .query({ code: other, state: "s" });
    const after = loginFrom(
      await next.set("Cookie", before.cookie).expect(status),
    );

    await get("/auth/me", before).expect(401);
    const me = await get("/auth/me", after).expect(200);
    expect(me.body.email).toBe(other);
    // Sessions in other browsers stay.
    await get("/auth/me", elsewhere).expect(200);
  });

  it("a sign-in works also when the session before can't be ended", async () => {
    const email = newEmail();
    const before = await register(email);
    const destroy = vi
      .spyOn(app.get(SessionService), "destroy")
      .mockRejectedValueOnce(new Error("valkey went away"));
    const after = loginFrom(
      await http()
        .post("/auth/login")
        .set("Cookie", before.cookie)
        .send({ email, password: PASSWORD })
        .expect(200),
    );
    expect(destroy).toHaveBeenCalledOnce();
    destroy.mockRestore();
    await get("/auth/me", after).expect(200);
  });

  it("a sign-in that is refused ends nothing", async () => {
    const before = await register();
    await http()
      .post("/auth/login")
      .set("Cookie", before.cookie)
      .send({ email: "nobody@example.com", password: PASSWORD })
      .expect(401);
    await get("/auth/me", before).expect(200);
  });
});
