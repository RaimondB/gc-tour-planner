// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The limits on imports and the fair turns (FR-I25, ADR-0014), over HTTP and
// against real PostGIS and Valkey. Signing in is replaced by a header, and the
// walking queue and the storing of walks are stubs.

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getQueueToken } from "@nestjs/bullmq";
import type { DynamicModule, INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import {
  GPX_MAX_POINTS,
  type GpxUploadResult,
  type GpxZipUploadResult,
  IMPORT_FILES_PER_HOUR,
  IMPORT_TEXTS,
  MAX_CACHES_PER_ACCOUNT,
  MAX_ORIGINALS_BYTES,
} from "@gctp/shared/gpx";
import type { Request } from "express";
import { strToU8, zipSync } from "fflate";
import { type Redis } from "ioredis";
import { sql } from "kysely";
import request from "supertest";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ActivitiesController } from "../../src/activities/activities.controller.js";
import { ActivitiesService } from "../../src/activities/activities.service.js";
import { ValkeyModule } from "../../src/auth/valkey.module.js";
import { VALKEY } from "../../src/auth/valkey.tokens.js";
import { DatabaseModule } from "../../src/database/database.module.js";
import { KYSELY } from "../../src/database/database.tokens.js";
import { ACCOUNT_TURNS } from "../../src/file-reading/account-turn.interceptor.js";
import { FileReadingModule } from "../../src/file-reading/file-reading.module.js";
import { GpxReader } from "../../src/file-reading/gpx-reader.service.js";
import type { Turns } from "../../src/file-reading/turns.js";
import { FreshnessModule } from "../../src/freshness/freshness.module.js";
import { GpxModule } from "../../src/gpx/gpx.module.js";
import { GpxService } from "../../src/gpx/gpx.service.js";
import { ImportCount } from "../../src/gpx/import-count.service.js";
import { HealthModule } from "../../src/health/health.module.js";
import { IngestModule } from "../../src/ingest/ingest.module.js";
import { QUEUE_WALKING_PRECOMPUTE } from "../../src/queues/queue.tokens.js";
import { fakeWalkingQueue, makeUser } from "./integration-helpers.js";
import { largeGpx } from "./large-gpx.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const fakeQueueModule: DynamicModule = {
  module: class FakeQueueModule {},
  global: true,
  providers: [
    {
      provide: getQueueToken(QUEUE_WALKING_PRECOMPUTE),
      useFactory: fakeWalkingQueue,
    },
  ],
  exports: [getQueueToken(QUEUE_WALKING_PRECOMPUTE)],
};

const INGEST_KEY = "test-ingest-key";

describe("limits on imports (PostGIS + Valkey via Testcontainers)", () => {
  let pg: PostgresFixture;
  let valkeyServer: StartedTestContainer;
  let valkey: Redis;
  let app: INestApplication;
  let uploadsDir: string;
  let me: string;
  let other: string;
  /** Uploads with this token count as this account's. */
  let ingestOwner: string;
  const env = { ...process.env };
  let n = 0;
  /** A small file unlike any other. */
  const smallGpx = (caches = 1) => {
    const prefix = (100 + n++).toString(36).toUpperCase();
    return largeGpx({ caches, prefix });
  };

  beforeAll(async () => {
    [pg, valkeyServer, uploadsDir] = await Promise.all([
      startPostgres(),
      new GenericContainer("valkey/valkey:8").withExposedPorts(6379).start(),
      mkdtemp(join(tmpdir(), "gctp-limits-")),
    ]);
    ingestOwner = await makeUser(pg.db);
    process.env.DATABASE_URL = pg.url;
    process.env.VALKEY_URL = `redis://${valkeyServer.getHost()}:${valkeyServer.getMappedPort(6379)}`;
    process.env.UPLOADS_DIR = uploadsDir;
    process.env.INGEST_API_ENABLED = "1";
    process.env.INGEST_API_KEY = INGEST_KEY;
    process.env.INGEST_OWNER_ID = ingestOwner;

    const ref = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        fakeQueueModule,
        FileReadingModule,
        FreshnessModule,
        GpxModule,
        HealthModule,
        IngestModule,
        ValkeyModule,
      ],
      controllers: [ActivitiesController],
      providers: [
        { provide: ActivitiesService, useValue: { preview: async () => ({}) } },
      ],
    }).compile();
    app = ref.createNestApplication({ logger: false });
    app.use((req: Request, _res: unknown, next: () => void) => {
      const id = req.header("x-account");
      if (id) req.user = { id } as Request["user"];
      next();
    });
    await app.listen(0, "127.0.0.1");
    valkey = app.get<Redis>(VALKEY);
  }, 180_000);

  afterAll(async () => {
    await app?.get(KYSELY).destroy();
    valkey?.disconnect();
    await app?.close();
    await valkeyServer?.stop();
    await stopPostgres(pg);
    await rm(uploadsDir, { recursive: true, force: true });
    process.env = env;
  });

  beforeEach(async () => {
    me = await makeUser(pg.db);
    other = await makeUser(pg.db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ---- what a user does --------------------------------------------------------

  const http = () => request(app.getHttpServer());

  const upload = (account: string, gpx: string, name = "a.gpx") =>
    http()
      .post("/gpx/upload")
      .set("x-account", account)
      .attach("file", Buffer.from(gpx), name);

  const uploadZip = (account: string, files: Record<string, string>) =>
    http()
      .post("/gpx/upload-zip")
      .set("x-account", account)
      .attach(
        "file",
        Buffer.from(
          zipSync(
            Object.fromEntries(
              Object.entries(files).map(([name, gpx]) => [name, strToU8(gpx)]),
            ),
          ),
        ),
        "a.zip",
      );

  /** An upload of which the last part is only sent with `finish`. */
  function startUpload(account: string, gpx: string) {
    const head =
      '--x\r\nContent-Disposition: form-data; name="file"; filename="a.gpx"\r\n\r\n';
    const body = Buffer.from(`${head}${gpx}\r\n--x--\r\n`);
    const req = httpRequest({
      port: (app.getHttpServer().address() as AddressInfo).port,
      host: "127.0.0.1",
      method: "POST",
      path: "/gpx/upload",
      headers: {
        "x-account": account,
        "Content-Type": "multipart/form-data; boundary=x",
        "Content-Length": body.length,
      },
    });
    const status = new Promise<number>((resolve, reject) => {
      req.on("error", reject);
      req.on("response", (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
    });
    status.catch(() => undefined); // closing it is an error here
    req.write(body.subarray(0, -10));
    return {
      status,
      finish: () => req.end(body.subarray(-10)),
      close: () => req.destroy(),
    };
  }

  // ---- what we see of it -------------------------------------------------------

  const filesCounted = async (account: string) =>
    Number(await valkey.hget(`imports:${account}`, "files"));

  const useUp = (account: string, files: number) =>
    app.get(ImportCount).reserve(account, files);

  const cachesOf = async (account: string) =>
    Number(
      (
        await pg.db
          .selectFrom("caches")
          .select((eb) => eb.fn.countAll().as("count"))
          .where("owner_id", "=", account)
          .executeTakeFirstOrThrow()
      ).count,
    );

  const uploadsOf = (...accounts: string[]) =>
    pg.db
      .selectFrom("gpx_uploads")
      .select(["id", "filename", "status", "error", "raw_size_bytes"])
      .where("owner_id", "in", accounts)
      .orderBy("uploaded_at")
      .execute();

  // ---- fair turns --------------------------------------------------------------

  it("keeps answering while it reads a large file", async () => {
    // 60 MB, with few caches so that saving is quick.
    const gpx = largeGpx({ caches: 5_000, descriptionBytes: 12_000 });
    const start = performance.now();
    await app.get(GpxReader).readGpx(other, gpx);
    const reading = performance.now() - start;

    let ready = false;
    const answer = upload(me, gpx).then((res) => {
      ready = true;
      return res;
    });
    let slowest = 0;
    while (!ready) {
      const asked = performance.now();
      await http().get("/health").expect(200);
      slowest = Math.max(slowest, performance.now() - asked);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect((await answer).status).toBe(201);
    expect(slowest).toBeLessThan(reading / 3);
  });

  it("reads another account's file after the first file of a zip", async () => {
    const read = vi.spyOn(app.get(GpxReader), "readZipMember");
    const zip = uploadZip(me, {
      "a1.gpx": largeGpx({ caches: 2_000, descriptionBytes: 8_000 }),
      "a2.gpx": smallGpx(),
      "a3.gpx": smallGpx(),
    }).then((res) => res);
    await vi.waitFor(() => expect(read).toHaveBeenCalled(), 20_000);
    await upload(other, smallGpx(), "b1.gpx").expect(201);
    expect((await zip).status).toBe(201);

    expect((await uploadsOf(me, other)).map((u) => u.filename)).toEqual([
      "a1.gpx",
      "b1.gpx",
      "a2.gpx",
      "a3.gpx",
    ]);
  });

  it("reads another account's file after the first of two loose ones", async () => {
    const read = vi.spyOn(app.get(GpxReader), "readGpx");
    const first = upload(
      me,
      largeGpx({ caches: 2_000, descriptionBytes: 8_000 }),
      "a1.gpx",
    ).then((res) => res);
    await vi.waitFor(() => expect(read).toHaveBeenCalled(), 20_000);
    const second = upload(me, smallGpx(), "a2.gpx").then((res) => res);
    await upload(other, smallGpx(), "b1.gpx").expect(201);
    await Promise.all([first, second]);

    expect((await uploadsOf(me, other)).map((u) => u.filename)).toEqual([
      "a1.gpx",
      "b1.gpx",
      "a2.gpx",
    ]);
  });

  it("lets ten uploads wait; closed ones leave the line and don't count", async () => {
    const take = vi.spyOn(app.get<Turns>(ACCOUNT_TURNS), "take");
    const holding = startUpload(me, smallGpx());
    await vi.waitFor(() => expect(take).toHaveBeenCalledTimes(1));

    const small = startUpload(me, smallGpx());
    small.finish();
    const large = startUpload(
      me,
      largeGpx({ caches: 500, descriptionBytes: 20_000, prefix: "L" }),
    );
    const others = Array.from({ length: 8 }, () => startUpload(me, smallGpx()));
    await vi.waitFor(() => expect(take).toHaveBeenCalledTimes(11));

    const refused = await upload(me, smallGpx());
    expect(refused.status).toBe(429);
    expect(refused.body).toEqual({
      statusCode: 429,
      code: "too_many_imports",
      message: IMPORT_TEXTS.tooManyWaiting,
    });
    expect(refused.headers["retry-after"]).toBeUndefined();
    // Another account isn't held up.
    await upload(other, smallGpx()).expect(201);

    small.close();
    large.close();
    holding.finish();
    for (const waiting of others) waiting.finish();
    expect(await holding.status).toBe(201);
    for (const waiting of others) expect(await waiting.status).toBe(201);
    expect(await filesCounted(me)).toBe(9);
    // And nobody still holds the turn.
    await upload(me, smallGpx()).expect(201);
  });

  // ---- the hour ----------------------------------------------------------------

  it("refuses file 101 of an hour and says when to go on", async () => {
    await useUp(me, IMPORT_FILES_PER_HOUR - 1);
    const gpx = smallGpx();
    await upload(me, gpx).expect(201);

    for (const refused of [
      await upload(me, smallGpx()),
      await uploadZip(me, { "a.gpx": smallGpx() }),
    ]) {
      expect(refused.status).toBe(429);
      expect(refused.body).toEqual({
        statusCode: 429,
        code: "import_hour_full",
        message: IMPORT_TEXTS.hourFull,
      });
      const wait = Number(refused.headers["retry-after"]);
      expect(wait).toBeGreaterThan(3_500);
      expect(wait).toBeLessThanOrEqual(3_600);
    }
    await upload(other, smallGpx()).expect(201);
  });

  it("doesn't count a duplicate, unless it is imported again", async () => {
    const gpx = smallGpx();
    await upload(me, gpx).expect(201);
    const again = await upload(me, gpx).expect(201);
    expect((again.body as GpxUploadResult).duplicate).toBe(true);
    expect(await filesCounted(me)).toBe(1);

    await upload(me, gpx).field("force", "true").expect(201);
    expect(await filesCounted(me)).toBe(2);
  });

  it("doesn't give a place back to a later hour", async () => {
    const count = app.get(ImportCount);
    const hour = await count.reserve(me, 1);
    await valkey.del(`imports:${me}`); // the hour ends
    await count.giveBack(me, hour, 1);
    expect(await valkey.exists(`imports:${me}`)).toBe(0);

    await count.reserve(me, 5); // a new hour begins
    await count.giveBack(me, hour, 1);
    expect(await filesCounted(me)).toBe(5);
    expect(await valkey.pttl(`imports:${me}`)).toBeGreaterThan(3_500_000);
  });

  it("counts every file of a zip, and gives the duplicates back", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`${i}.gpx`, smallGpx()]),
    );
    await uploadZip(me, files).expect(201);
    expect(await filesCounted(me)).toBe(20);
    const again = await uploadZip(me, files).expect(201);
    expect(
      (again.body as GpxZipUploadResult).files.every(
        (f) => f.result?.duplicate,
      ),
    ).toBe(true);
    expect(await filesCounted(me)).toBe(20);
  });

  it("finishes a zip that began with one place left", async () => {
    await useUp(me, IMPORT_FILES_PER_HOUR - 1);
    const zip = await uploadZip(me, {
      "a.gpx": smallGpx(),
      "b.gpx": smallGpx(),
      "c.gpx": smallGpx(),
    }).expect(201);
    expect((zip.body as GpxZipUploadResult).files.map((f) => f.status)).toEqual(
      ["done", "done", "done"],
    );
    await upload(me, smallGpx()).expect(429);
  });

  it("has no hourly limit for lab updates, walks and the ingestion API", async () => {
    await useUp(me, IMPORT_FILES_PER_HOUR);
    await useUp(ingestOwner, IMPORT_FILES_PER_HOUR);
    await app.get(GpxService).ingest(me, "lab", smallGpx());
    await http()
      .post("/activities/preview")
      .set("x-account", me)
      .attach("file", Buffer.from("<gpx/>"), "walk.gpx")
      .expect(200);
    await http()
      .post("/ingest/gpx")
      .set("Authorization", `Bearer ${INGEST_KEY}`)
      .attach("file", Buffer.from(smallGpx()), "a.gpx")
      .expect(201);
    expect(await filesCounted(me)).toBe(IMPORT_FILES_PER_HOUR);
    expect(await filesCounted(ingestOwner)).toBe(IMPORT_FILES_PER_HOUR);
  });

  // ---- large files and full accounts -------------------------------------------

  it("saves a file with 14,000 waypoints", async () => {
    const res = await upload(
      me,
      largeGpx({ caches: 1_000, waypoints: 14_000 }),
    ).expect(201);
    expect(res.body).toMatchObject({
      cachesUpserted: 1_000,
      waypointsInserted: 14_000,
    });
  });

  it("refuses a file with too many points; the rest of the zip goes on", async () => {
    const zip = await uploadZip(me, {
      "big.gpx": largeGpx({ caches: 1, waypoints: GPX_MAX_POINTS }),
      "small.gpx": smallGpx(),
    }).expect(201);
    expect((zip.body as GpxZipUploadResult).files).toMatchObject([
      { name: "big.gpx", status: "error", message: IMPORT_TEXTS.tooManyPoints },
      { name: "small.gpx", status: "done" },
    ]);
  });

  it("counts an unreadable file and doesn't keep its original", async () => {
    const res = await upload(me, "<gpx><!-- ").expect(400);
    expect((res.body as { message: string }).message).toMatch(
      /^Failed to parse GPX: /,
    );
    expect(await filesCounted(me)).toBe(1);
    const [failed] = await uploadsOf(me);
    expect(failed).toMatchObject({ status: "failed", raw_size_bytes: null });
    expect(await readdir(uploadsDir)).not.toContain(`${failed!.id}.gpx.gz`);
  });

  it("holds up to 100,000 caches, and still updates them when full", async () => {
    const gpx = smallGpx(2);
    await upload(me, gpx).expect(201);
    await sql`
      INSERT INTO caches (owner_id, source, source_id, code, type, name, location, raw)
      SELECT ${me}::uuid, 'gpx', 'F' || i, 'F' || i, 'Traditional Cache', 'Made up',
             ST_SetSRID(ST_MakePoint(5, 10), 4326)::geography, '{}'::jsonb
        FROM generate_series(1, ${MAX_CACHES_PER_ACCOUNT - 3}::int) i
    `.execute(pg.db);

    const zip = await uploadZip(me, {
      "1-two-new.gpx": smallGpx(2),
      "2-one-new.gpx": smallGpx(1),
      "3-update.gpx": gpx.replace("made up", "made up again"),
    }).expect(201);
    expect((zip.body as GpxZipUploadResult).files).toMatchObject([
      {
        name: "1-two-new.gpx",
        status: "error",
        message: IMPORT_TEXTS.accountFull,
      },
      { name: "2-one-new.gpx", status: "done" },
      {
        name: "3-update.gpx",
        status: "done",
        result: { stats: { updated: 2 } },
      },
    ]);
    expect(await cachesOf(me)).toBe(MAX_CACHES_PER_ACCOUNT);
  });

  it("removes the oldest originals above 500 MB; their caches stay", async () => {
    const files = [smallGpx(), smallGpx(), smallGpx()];
    const ids: string[] = [];
    for (const gpx of files.slice(0, 2))
      ids.push(
        ((await upload(me, gpx).expect(201)).body as GpxUploadResult).uploadId,
      );
    // The second one takes all there is.
    await pg.db
      .updateTable("gpx_uploads")
      .set({ raw_size_bytes: BigInt(MAX_ORIGINALS_BYTES - 1) })
      .where("id", "=", ids[1]!)
      .execute();
    const theirs = await upload(other, smallGpx()).expect(201);

    const third = await upload(me, files[2]!).expect(201);
    ids.push((third.body as GpxUploadResult).uploadId);

    expect((await uploadsOf(me)).map((u) => u.raw_size_bytes !== null)).toEqual(
      [false, false, true],
    );
    const stored = await readdir(uploadsDir);
    expect(ids.map((id) => stored.includes(`${id}.gpx.gz`))).toEqual([
      false,
      false,
      true,
    ]);
    expect(stored).toContain(
      `${(theirs.body as GpxUploadResult).uploadId}.gpx.gz`,
    );
    expect(await cachesOf(me)).toBe(3);
    const again = await upload(me, files[0]!).expect(201);
    expect((again.body as GpxUploadResult).duplicate).toBe(true);
  });
});
