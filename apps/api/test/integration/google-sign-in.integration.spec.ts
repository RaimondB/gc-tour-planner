// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// The first Google sign-in to an account confirms its email address and resets
// the earlier sign-in methods: password, sessions, paired devices and approved
// pairings (FR-P5b, ADR-0021 §5). Over HTTP, against real PostGIS and Valkey;
// only the exchange with Google is replaced.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import type { Tours } from "@gctp/shared";
import cookieParser from "cookie-parser";
import { sql } from "kysely";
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
import { AuthModule } from "../../src/auth/auth.module.js";
import { PasswordService } from "../../src/auth/password.service.js";
import { ResetNoticeService } from "../../src/auth/reset-notice.service.js";
import { SessionService } from "../../src/auth/session.service.js";
import { UsersRepository } from "../../src/auth/users.repository.js";
import { ValkeyModule } from "../../src/auth/valkey.module.js";
import { VALKEY } from "../../src/auth/valkey.tokens.js";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { DatabaseModule } from "../../src/database/database.module.js";
import { KYSELY } from "../../src/database/database.tokens.js";
import { courseServiceProvider } from "../../src/devices/course-service.client.js";
import { DeviceApiController } from "../../src/devices/device-api.controller.js";
import { DeviceAuthGuard } from "../../src/devices/device-auth.guard.js";
import { DevicePairingController } from "../../src/devices/device-pairing.controller.js";
import { DevicePairingService } from "../../src/devices/device-pairing.service.js";
import { DeviceToursService } from "../../src/devices/device-tours.service.js";
import { DevicesController } from "../../src/devices/devices.controller.js";
import { DevicesRepository } from "../../src/devices/devices.repository.js";
import { GarminService } from "../../src/garmin/garmin.service.js";
import type { GpxStorageService } from "../../src/gpx/gpx-storage.service.js";
import type { PrivacyConfig } from "../../src/privacy/privacy.config.js";
import { PrivacyRepository } from "../../src/privacy/privacy.repository.js";
import {
  ConsentPurgeRegistry,
  PrivacyService,
} from "../../src/privacy/privacy.service.js";
import { SavedToursRepository } from "../../src/saved-tours/saved-tours.repository.js";
import { SavedToursService } from "../../src/saved-tours/saved-tours.service.js";
import {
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
const NEW_PASSWORD = "second-passphrase-42";
const MIGRATION = fileURLToPath(
  new URL(
    "../../../../packages/db/migrations/1790700000000_users_email_confirmed.sql",
    import.meta.url,
  ),
);

/** A signed-in browser. */
interface Login {
  cookie: string;
  csrf: string;
}

/** A promise and the function that settles it. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

describe("first Google sign-in (PostGIS + Valkey via Testcontainers)", () => {
  let pg: PostgresFixture;
  let valkey: StartedTestContainer;
  let app: INestApplication;
  let sessions: SessionService;
  let trip: RoundTrip;
  const env = { ...process.env };
  let n = 0;
  const newEmail = () => `person${++n}@example.com`;

  beforeAll(async () => {
    [pg, valkey] = await Promise.all([
      startPostgres(),
      new GenericContainer("valkey/valkey:8").withExposedPorts(6379).start(),
    ]);
    Object.assign(process.env, GOOGLE_ENV);
    process.env.DATABASE_URL = pg.url;
    process.env.VALKEY_URL = `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`;
    process.env.OAUTH_POST_LOGIN_REDIRECT = "/?from=google";
    delete process.env.AUTH_DEV_BYPASS;
    delete process.env.FIT_COURSE_SERVICE_URL;

    const ref = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ThrottlerModule.forRoot([{ limit: 1000, ttl: 60_000 }]),
        DatabaseModule,
        ValkeyModule,
        AuthModule,
      ],
      controllers: [
        DevicePairingController,
        DevicesController,
        DeviceApiController,
      ],
      // What DevicesModule provides, without the queues GarminModule needs.
      providers: [
        DevicesRepository,
        DevicePairingService,
        DeviceAuthGuard,
        DeviceToursService,
        courseServiceProvider,
        SavedToursRepository,
        CachesRepository,
        { provide: GarminService, useValue: {} },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = ref.createNestApplication({ logger: false });
    app.use(cookieParser());
    googleConfirmsTheCode(app);
    // Listening once: supertest would close a server it opened itself while
    // another request is still held back.
    await app.listen(0, "127.0.0.1");
    sessions = app.get(SessionService);
    trip = await startGoogle(app);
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

  // ---- the app, as its users see it ------------------------------------------

  function loginFrom(res: request.Response): Login {
    const cookies = ((res.headers["set-cookie"] ?? []) as string[]).map(
      (c) => c.split(";")[0]!,
    );
    const csrf = cookies.find((c) => c.startsWith("csrf="));
    if (!csrf) throw new Error(`no session: ${res.status} ${res.text}`);
    return { cookie: cookies.join("; "), csrf: csrf.slice("csrf=".length) };
  }

  const http = () => request(app.getHttpServer());

  const post = (path: string, login: Login, body: object) =>
    http()
      .post(path)
      .set("Cookie", login.cookie)
      .set("X-CSRF-Token", login.csrf)
      .send(body);

  const registerRequest = (email: string, password = PASSWORD) =>
    http()
      .post("/auth/register")
      .send({ email, password, displayName: "Person" });

  const register = async (email: string) =>
    loginFrom(await registerRequest(email).expect(201));

  const passwordLogin = (email: string, password = PASSWORD) =>
    http().post("/auth/login").send({ email, password });

  const google = (email: string) =>
    http()
      .get("/auth/google/callback")
      .query({ code: email, state: trip.state })
      .set("Cookie", trip.cookie);

  /** Back at the sign-in page, without a session. */
  function expectNotCompleted(res: request.Response): void {
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login?google=failed");
    const cookies = String(res.headers["set-cookie"] ?? "");
    expect(cookies).not.toMatch(/(sid|csrf)=/);
  }

  const signedIn = async (login: Login) =>
    (await http().get("/auth/me").set("Cookie", login.cookie)).status === 200;

  async function startPairing() {
    const res = await http().post("/device/v1/pair").send({}).expect(200);
    return res.body as { userCode: string; deviceCode: string };
  }

  const approve = (login: Login, userCode: string) =>
    post("/devices/approve", login, { userCode, name: "My watch" });

  const poll = async (deviceCode: string) =>
    (await http().post("/device/v1/token").send({ deviceCode }).expect(200))
      .body as { status: string; token?: string };

  async function pairDevice(login: Login): Promise<string> {
    const p = await startPairing();
    await approve(login, p.userCode).expect(204);
    return (await poll(p.deviceCode)).token!;
  }

  const deviceStatus = async (token: string) =>
    (
      await http()
        .get("/device/v1/tours")
        .set("Authorization", `Bearer ${token}`)
    ).status;

  const user = (email: string) =>
    pg.db
      .selectFrom("users")
      .selectAll()
      .where("email", "=", email)
      .executeTakeFirstOrThrow();

  /** Until `work` is done, or a statement waits for another one's lock. */
  async function settledOrWaiting(work: Promise<unknown>): Promise<void> {
    let settled = false;
    const done = () => void (settled = true);
    work.then(done, done);
    for (let i = 0; i < 500 && !settled; i++) {
      const { rows } = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`.execute(
        pg.db,
      );
      if (rows[0]!.n > 0) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    if (!settled) throw new Error("neither done nor waiting for a lock");
  }

  const sessionCount = async (userId: string) => {
    const valkeyClient = app.get(VALKEY);
    let count = 0;
    for (const key of await valkeyClient.keys("sess:*")) {
      const raw = await valkeyClient.get(key);
      if (raw && JSON.parse(raw).sub === userId) count++;
    }
    return count;
  };

  // ---- the reset -------------------------------------------------------------

  it("refuses the earlier password after the first Google sign-in", async () => {
    const email = newEmail();
    await register(email);
    await passwordLogin(email).expect(200);

    await google(email).expect(302);

    await passwordLogin(email).expect(401);
  });

  it("ends the earlier session; the new one works, and the app is told", async () => {
    const email = newEmail();
    const before = await register(email);

    const res = await google(email).expect(302);

    expect(await signedIn(before)).toBe(false);
    expect(await signedIn(loginFrom(res))).toBe(true);
    // Keeps the query the configured address already has.
    expect(res.headers.location).toBe("/?from=google&google_linked=1");
  });

  it("disconnects a paired device and drops an approved pairing", async () => {
    const email = newEmail();
    const before = await register(email);
    const token = await pairDevice(before);
    expect(await deviceStatus(token)).toBe(200);
    const waiting = await startPairing();
    await approve(before, waiting.userCode).expect(204);

    await google(email).expect(302);

    expect(await deviceStatus(token)).toBe(401);
    expect(await poll(waiting.deviceCode)).toEqual({ status: "expired" });
  });

  it("does the same when Google writes the address with other capitals", async () => {
    const email = newEmail();
    const before = await register(email);
    const token = await pairDevice(before);

    const res = await google(email.toUpperCase()).expect(302);

    expect(await signedIn(before)).toBe(false);
    expect(await signedIn(loginFrom(res))).toBe(true);
    expect(await deviceStatus(token)).toBe(401);
    await passwordLogin(email).expect(401);
  });

  it("does the same when a password registration comes just before the Google account", async () => {
    const email = newEmail();
    const users = app.get(UsersRepository);
    let registered!: Login;
    vi.spyOn(users, "findByEmail").mockImplementationOnce(async () => {
      registered = await register(email); // after the lookup found nothing
      return undefined;
    });

    const res = await google(email).expect(302);

    expect(await signedIn(registered)).toBe(false);
    expect(await signedIn(loginFrom(res))).toBe(true);
    expect(res.headers.location).toContain("google_linked=1");
    await passwordLogin(email).expect(401);
  });

  // ---- once, and only this account -------------------------------------------

  it("happens once: a password set afterwards survives the next Google sign-in", async () => {
    const email = newEmail();
    await register(email);
    const first = await google(email).expect(302);
    const login = loginFrom(first);
    // The earlier password is gone, so a new one needs no current password.
    await post("/auth/password", login, { newPassword: NEW_PASSWORD }).expect(
      204,
    );
    const token = await pairDevice(login);

    const second = await google(email).expect(302);

    expect(second.headers.location).toBe("/?from=google");
    expect(await signedIn(login)).toBe(true);
    expect(await deviceStatus(token)).toBe(200);
    await passwordLogin(email, NEW_PASSWORD).expect(200);
  });

  it("resets nothing for an account that Google sign-in made", async () => {
    const email = newEmail();
    const first = await google(email).expect(302);
    expect(first.headers.location).toBe("/?from=google");
    expect((await user(email)).email_confirmed).toBe(true);
    const login = loginFrom(first);
    await post("/auth/password", login, { newPassword: PASSWORD }).expect(204);

    const second = await google(email).expect(302);

    expect(second.headers.location).toBe("/?from=google");
    expect(await signedIn(login)).toBe(true);
    await passwordLogin(email).expect(200);
  });

  it("changes nothing for someone who only uses a password", async () => {
    const email = newEmail();
    const login = await register(email);
    await post("/auth/password", login, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    }).expect(204);
    expect(await signedIn(login)).toBe(true);
    await passwordLogin(email).expect(401);
    await passwordLogin(email, NEW_PASSWORD).expect(200);
    expect((await user(email)).email_confirmed).toBe(false);
  });

  it("keeps the account's caches, tours and walks, and everything of other users", async () => {
    const email = newEmail();
    await register(email);
    const ownerId = (await user(email)).id;
    const cacheId = Number(
      (
        await pg.db
          .insertInto("caches")
          .values({
            owner_id: ownerId,
            source: "gpx",
            source_id: "GCKEEP1",
            code: "GCKEEP1",
            type: "Traditional",
            name: "Kept",
            location: sql<string>`ST_SetSRID(ST_MakePoint(5.9, 51.9), 4326)::geography`,
            raw: { test: true },
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id,
    );
    const plan = {
      orderedCacheIds: [cacheId],
      droppedCacheIds: [],
      polyline: {
        type: "LineString",
        coordinates: [
          [5.9, 51.9],
          [5.901, 51.9],
          [5.9, 51.9],
        ],
      },
      totals: { meters: 200, seconds: 180, visitMinutes: 5 },
      parking: {
        type: "user",
        point: { type: "Point", coordinates: [5.9, 51.9] },
        reason: "test",
        fallback: false,
      },
      scoreBreakdown: {},
      legs: [],
    } as Tours.PlanResult;
    const tour = await new SavedToursService(
      new SavedToursRepository(pg.db),
      new CachesRepository(pg.db),
    ).save(ownerId, { name: "Kept tour", plan });
    await pg.db
      .insertInto("activities")
      .values({
        owner_id: ownerId,
        tour_id: tour.id,
        started_at: new Date("2026-12-01T10:00:00Z"),
        ended_at: new Date("2026-12-01T12:00:00Z"),
        source: "gpx",
        points: JSON.stringify([]),
        geom: sql<string>`ST_GeogFromText('LINESTRING(5.9 51.9, 5.902 51.901)')`,
        stats: JSON.stringify({}),
      })
      .execute();
    const otherEmail = newEmail();
    const other = await register(otherEmail);
    const otherToken = await pairDevice(other);
    const otherWaiting = await startPairing();
    await approve(other, otherWaiting.userCode).expect(204);

    const res = await google(email).expect(302);
    expect(res.headers.location).toContain("google_linked=1");

    expect((await user(email)).id).toBe(ownerId);
    for (const table of ["caches", "tours", "activities"] as const) {
      const rows = await sql<{
        n: number;
      }>`SELECT count(*)::int AS n FROM ${sql.table(table)} WHERE owner_id = ${ownerId}`.execute(
        pg.db,
      );
      expect([table, rows.rows[0]!.n]).toEqual([table, 1]);
    }
    expect(await signedIn(other)).toBe(true);
    expect(await deviceStatus(otherToken)).toBe(200);
    expect((await poll(otherWaiting.deviceCode)).status).toBe("ok");
    await passwordLogin(otherEmail).expect(200);
  });

  // ---- failures halfway ------------------------------------------------------

  it("gives no session when ending the sessions fails; the next attempt completes", async () => {
    const email = newEmail();
    const before = await register(email);
    const token = await pairDevice(before);
    vi.spyOn(sessions, "destroyAllForUser").mockRejectedValueOnce(
      new Error("valkey went away"),
    );

    expectNotCompleted(await google(email));

    const res = await google(email).expect(302);
    expect(res.headers.location).toContain("google_linked=1");
    expect(await signedIn(before)).toBe(false);
    expect(await deviceStatus(token)).toBe(401);
  });

  it("gives no session when disconnecting devices fails; the next attempt completes", async () => {
    const email = newEmail();
    const token = await pairDevice(await register(email));
    vi.spyOn(app.get(DevicesRepository), "disconnectAll").mockRejectedValueOnce(
      new Error("database went away"),
    );

    expectNotCompleted(await google(email));

    const res = await google(email).expect(302);
    expect(res.headers.location).toContain("google_linked=1");
    expect(await deviceStatus(token)).toBe(401);
  });

  it("still says what was reset when storing the new session fails first", async () => {
    const email = newEmail();
    await register(email);
    vi.spyOn(sessions, "create").mockRejectedValueOnce(
      new Error("valkey went away"),
    );

    expectNotCompleted(await google(email));
    const ttl = await app
      .get(VALKEY)
      .ttl(`reset-notice:${(await user(email)).id}`);
    expect(ttl / 86_400).toBeCloseTo(30, 1);

    const second = await google(email).expect(302);
    expect(second.headers.location).toBe("/?from=google&google_linked=1");
    const third = await google(email).expect(302);
    expect(third.headers.location).toBe("/?from=google");
  });

  it("forgets the message of a deleted account", async () => {
    const notices = app.get(ResetNoticeService);
    const [deleted, other] = ["deleted-account", "other-account"];
    await notices.remember(deleted);
    await notices.remember(other);
    await notices.forget(deleted);
    expect(await notices.take(deleted)).toBe(false);
    expect(await notices.take(other)).toBe(true);
  });

  it("refuses the sign-in when the password keeps coming back, at most three rounds", async () => {
    const email = newEmail();
    await register(email);
    const { id } = await user(email);
    const real = sessions.destroyAllForUser.bind(sessions);
    const rounds = vi
      .spyOn(sessions, "destroyAllForUser")
      .mockImplementation(async (userId) => {
        const ended = await real(userId);
        await pg.db
          .updateTable("users")
          .set({ password_hash: "set-in-between" })
          .where("id", "=", id)
          .execute();
        return ended;
      });

    expectNotCompleted(await google(email));
    expect(rounds).toHaveBeenCalledTimes(3);
    expect((await user(email)).email_confirmed).toBe(false);
  });

  // ---- requests running at the same moment -----------------------------------

  it("a password login running at the same moment doesn't survive", async () => {
    const email = newEmail();
    await register(email);
    const { id } = await user(email);
    const passwords = app.get(PasswordService);
    const verify = passwords.verify.bind(passwords);
    vi.spyOn(passwords, "verify").mockImplementationOnce(async (...args) => {
      const ok = await verify(...args);
      await google(email).expect(302);
      return ok;
    });

    const late = await passwordLogin(email);

    expect(late.status).toBe(401);
    expect(late.body.message).toBe("Invalid credentials");
    expect(await sessionCount(id)).toBe(1); // Google's
  });

  it("a registration that finishes after the reset gets no session", async () => {
    const email = newEmail();
    const create = sessions.create.bind(sessions);
    vi.spyOn(sessions, "create").mockImplementationOnce(async (u) => {
      await google(email).expect(302); // the account exists, its session not yet
      return create(u);
    });

    const late = await registerRequest(email);

    expect(late.status).toBe(409);
    expect(late.body.message).toBe("Email already registered");
    expect(await sessionCount((await user(email)).id)).toBe(1);
  });

  function withoutAccount(): Promise<string> {
    const privacy = new PrivacyService(
      new PrivacyRepository(pg.db),
      new ConsentPurgeRegistry(),
      app.get(UsersRepository),
      app.get(PasswordService),
      sessions,
      app.get(ResetNoticeService),
      {} as GpxStorageService, // the account has no uploads
      { backupRetentionDays: 90 } as PrivacyConfig,
    );
    const create = sessions.create.bind(sessions);
    return new Promise((resolve) => {
      vi.spyOn(sessions, "create").mockImplementationOnce(async (u) => {
        const deleted = privacy
          .deleteAccount(u.id, { email: u.email, password: PASSWORD })
          .then(() => u.id);
        resolve(deleted); // a failure reaches the test too
        await deleted;
        return create(u);
      });
    });
  }

  it("a password login needs an account that exists", async () => {
    const email = newEmail();
    await register(email);
    const deleted = withoutAccount();

    const late = await passwordLogin(email);

    expect(await sessionCount(await deleted)).toBe(0);
    expect(late.status).toBe(401);
    expect(late.body.message).toBe("Invalid credentials");
  });

  it("a registration needs an account that exists", async () => {
    const email = newEmail();
    const deleted = withoutAccount();

    const late = await registerRequest(email);

    expect(await sessionCount(await deleted)).toBe(0);
    expect(late.status).toBe(409);
    await register(email); // the address is free again
  });

  it("a Google sign-in needs an account that exists", async () => {
    const email = newEmail();
    const before = loginFrom(await google(email).expect(302));
    const deleted = withoutAccount();

    const late = await google(email);

    const id = await deleted;
    expect(await sessionCount(id)).toBe(0);
    expectNotCompleted(late);
    expect(await signedIn(before)).toBe(false);
    // The next one starts a new account.
    const next = loginFrom(await google(email).expect(302));
    expect(await signedIn(next)).toBe(true);
    expect((await user(email)).id).not.toBe(id);
  });

  it("a password change running at the same moment doesn't survive", async () => {
    const email = newEmail();
    const before = await register(email);
    const passwords = app.get(PasswordService);
    const hash = passwords.hash.bind(passwords);
    vi.spyOn(passwords, "hash").mockImplementationOnce(async (plain) => {
      await google(email).expect(302);
      return hash(plain);
    });

    const late = await post("/auth/password", before, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });

    expect(late.status).toBe(409);
    expect((await user(email)).password_hash).toBeNull();
    await passwordLogin(email, NEW_PASSWORD).expect(401);
  });

  it("a password change past its session check doesn't undo a sign-in that finishes before it writes", async () => {
    const email = newEmail();
    const before = await register(email);
    const exists = sessions.exists.bind(sessions);
    vi.spyOn(sessions, "exists").mockImplementationOnce(async (sid) => {
      const ok = await exists(sid);
      expect(ok).toBe(true);
      await google(email).expect(302);
      return ok;
    });

    await post("/auth/password", before, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    }).expect(409);

    expect((await user(email)).password_hash).toBeNull();
  });

  it("the same when it read the account just after the password was removed", async () => {
    const email = newEmail();
    const before = await register(email);
    const users = app.get(UsersRepository);
    const arrived = gate();
    const removed = gate();
    const checked = gate();
    const done = gate();

    const findById = users.findById.bind(users);
    vi.spyOn(users, "findById").mockImplementationOnce(async (id) => {
      arrived.open();
      await removed.opened;
      const row = await findById(id);
      expect(row).toMatchObject({ passwordHash: null, emailConfirmed: false });
      return row;
    });
    const exists = sessions.exists.bind(sessions);
    vi.spyOn(sessions, "exists").mockImplementationOnce(async (sid) => {
      const ok = await exists(sid);
      expect(ok).toBe(true); // the sessions are ended just after this
      checked.open();
      await done.opened;
      return ok;
    });
    const change = post("/auth/password", before, {
      newPassword: NEW_PASSWORD,
    }).then((r) => r);
    await arrived.opened;
    const end = sessions.destroyAllForUser.bind(sessions);
    vi.spyOn(sessions, "destroyAllForUser").mockImplementationOnce(
      async (id) => {
        removed.open();
        await checked.opened;
        return end(id);
      },
    );
    await google(email).expect(302);
    done.open();

    expect((await change).status).toBe(409);
    expect((await user(email)).password_hash).toBeNull();
  });

  it("of two password changes at the same moment, the later write is refused", async () => {
    const email = newEmail();
    const login = await register(email);
    const exists = sessions.exists.bind(sessions);
    vi.spyOn(sessions, "exists").mockImplementationOnce(async (sid) => {
      await post("/auth/password", login, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      }).expect(204);
      return exists(sid);
    });

    await post("/auth/password", login, {
      currentPassword: PASSWORD,
      newPassword: "third-passphrase-43",
    }).expect(409);

    await passwordLogin(email, NEW_PASSWORD).expect(200);
  });

  it("a password change that sees the password already removed doesn't survive", async () => {
    const email = newEmail();
    const before = await register(email);
    const users = app.get(UsersRepository);
    const passwords = app.get(PasswordService);
    const arrived = gate();
    const removed = gate();
    const read = gate();
    const confirmed = gate();

    // The change is past the session check and waits to read the account …
    const findById = users.findById.bind(users);
    vi.spyOn(users, "findById").mockImplementationOnce(async (id) => {
      arrived.open();
      await removed.opened;
      return findById(id);
    });
    // … reads it without a password, and writes after the sign-in is done.
    const hash = passwords.hash.bind(passwords);
    vi.spyOn(passwords, "hash").mockImplementationOnce(async (plain) => {
      read.open();
      await confirmed.opened;
      return hash(plain);
    });
    const end = sessions.destroyAllForUser.bind(sessions);
    vi.spyOn(sessions, "destroyAllForUser").mockImplementationOnce(
      async (id) => {
        const ended = await end(id);
        removed.open();
        await read.opened;
        return ended;
      },
    );

    const change = post("/auth/password", before, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    }).then((r) => r);
    await arrived.opened;
    await google(email).expect(302);
    removed.open();
    confirmed.open();

    expect((await change).status).toBe(409);
    expect((await user(email)).password_hash).toBeNull();
    await passwordLogin(email, NEW_PASSWORD).expect(401);
  });

  it("a device approved between ending the sessions and dropping the pairings isn't paired", async () => {
    const email = newEmail();
    const before = await register(email);
    const waiting = await startPairing();
    const pairing = app.get(DevicePairingService);
    const arrived = gate();
    const ended = gate();
    const approveNow = pairing.approve.bind(pairing);
    vi.spyOn(pairing, "approve").mockImplementationOnce(async (...args) => {
      arrived.open(); // past the session check of the request
      await ended.opened;
      return approveNow(...args);
    });

    const late = approve(before, waiting.userCode).then((r) => r);
    await arrived.opened;
    const end = sessions.destroyAllForUser.bind(sessions);
    vi.spyOn(sessions, "destroyAllForUser").mockImplementationOnce(
      async (id) => {
        const count = await end(id);
        ended.open();
        await late;
        return count;
      },
    );
    await google(email).expect(302);
    ended.open();

    expect((await late).status).toBe(401);
    expect((await poll(waiting.deviceCode)).status).not.toBe("ok");
  });

  it("a device approved after the pairings were dropped isn't paired", async () => {
    const email = newEmail();
    const before = await register(email);
    const waiting = await startPairing();
    const pairing = app.get(DevicePairingService);
    const approveNow = pairing.approve.bind(pairing);
    vi.spyOn(pairing, "approve").mockImplementationOnce(async (...args) => {
      await google(email).expect(302);
      return approveNow(...args);
    });

    await approve(before, waiting.userCode).expect(401);

    expect((await poll(waiting.deviceCode)).status).not.toBe("ok");
  });

  it("the reset waits for an approval that is being written, then drops it", async () => {
    const email = newEmail();
    const before = await register(email);
    const waiting = await startPairing();
    const exists = sessions.exists.bind(sessions);
    let reset!: Promise<request.Response>;
    let resetDone = false;
    vi.spyOn(sessions, "exists").mockImplementationOnce(async (sid) => {
      const ok = await exists(sid);
      reset = google(email).then((r) => {
        resetDone = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 300));
      expect(resetDone).toBe(false);
      return ok;
    });

    await approve(before, waiting.userCode).expect(204);
    expect((await reset).status).toBe(302);

    expect((await poll(waiting.deviceCode)).status).toBe("expired");
  });

  it("an approval past its session check is dropped, also when the reset is already dropping pairings", async () => {
    const email = newEmail();
    const before = await register(email);
    const waiting = await startPairing();
    const pairing = app.get(DevicePairingService);
    const devices = app.get(DevicesRepository);
    const arrived = gate();
    const removed = gate();
    const checked = gate();
    let dropping: Promise<void> | undefined;
    const dropStarted = gate();

    // The approval takes the lock only after the password was removed …
    const approveNow = pairing.approve.bind(pairing);
    vi.spyOn(pairing, "approve").mockImplementationOnce(async (...args) => {
      arrived.open();
      await removed.opened;
      return approveNow(...args);
    });
    // … finds its session, and writes once the reset is at the pairings.
    const exists = sessions.exists.bind(sessions);
    vi.spyOn(sessions, "exists").mockImplementationOnce(async (sid) => {
      const ok = await exists(sid);
      expect(ok).toBe(true);
      checked.open();
      await dropStarted.opened;
      await settledOrWaiting(dropping!);
      return ok;
    });
    const late = approve(before, waiting.userCode).then((r) => r);
    await arrived.opened;
    const end = sessions.destroyAllForUser.bind(sessions);
    vi.spyOn(sessions, "destroyAllForUser").mockImplementationOnce(
      async (id) => {
        removed.open();
        await checked.opened;
        return end(id);
      },
    );
    const disconnect = devices.disconnectAll.bind(devices);
    vi.spyOn(devices, "disconnectAll").mockImplementationOnce((...args) => {
      dropping = disconnect(...args);
      dropStarted.open();
      return dropping;
    });

    await google(email).expect(302);

    expect((await late).status).toBe(204);
    expect((await poll(waiting.deviceCode)).status).toBe("expired");
  });

  it("a device that collects its token between the two steps of disconnecting isn't paired", async () => {
    const email = newEmail();
    const before = await register(email);
    const waiting = await startPairing();
    await approve(before, waiting.userCode).expect(204);
    const devices = app.get(DevicesRepository);

    // Runs a poll right after the first of the two statements.
    let collected: ReturnType<typeof poll> | undefined;
    const steps = new Set<unknown>();
    const between = new DevicesRepository(
      pg.db.withPlugin({
        transformQuery: ({ node, queryId }) => {
          if (
            node.kind === "DeleteQueryNode" ||
            node.kind === "UpdateQueryNode"
          )
            steps.add(queryId);
          return node;
        },
        transformResult: async ({ result, queryId }) => {
          if (steps.has(queryId) && !collected) {
            collected = poll(waiting.deviceCode);
            await settledOrWaiting(collected);
          }
          return result;
        },
      }),
    );
    vi.spyOn(devices, "disconnectAll").mockImplementationOnce((...args) =>
      between.disconnectAll(...args),
    );

    await google(email).expect(302);

    const answer = await collected!;
    if (answer.token) expect(await deviceStatus(answer.token)).toBe(401);
    else expect(answer.status).toBe("expired");
    expect((await poll(waiting.deviceCode)).status).toBe("expired");
  });

  // ---- the migration ---------------------------------------------------------

  it("the migration marks accounts without a password confirmed, the others not", async () => {
    const [up, down] = readFileSync(MIGRATION, "utf8")
      .split("-- Up Migration")[1]!
      .split("-- Down Migration");
    const id = `migration${++n}`;
    const rows = await pg.db.transaction().execute(async (trx) => {
      await sql.raw(down!).execute(trx);
      await sql`INSERT INTO users (email, display_name, password_hash) VALUES
        (${`${id}-google@example.com`}, 'G', NULL),
        (${`${id}-password@example.com`}, 'P', 'hash')`.execute(trx);
      await sql.raw(up!).execute(trx);
      await sql`INSERT INTO users (email, display_name) VALUES
        (${`${id}-later@example.com`}, 'L')`.execute(trx);
      return trx
        .selectFrom("users")
        .select(["email", "email_confirmed"])
        .where("email", "like", `${id}-%`)
        .orderBy("email")
        .execute();
    });
    expect(rows.map((r) => [r.email, r.email_confirmed])).toEqual([
      [`${id}-google@example.com`, true],
      [`${id}-later@example.com`, false],
      [`${id}-password@example.com`, false],
    ]);
  });
});
