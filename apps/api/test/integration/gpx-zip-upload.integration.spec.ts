// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// FR-I21 — POST /gpx/upload-zip ingests a Pocket Query zip member by member
// through the ordinary ingest path: cache files before waypoint files (so a
// PQ's -wpts.gpx attaches to its caches even when it comes first in the
// archive), one upload row + raw file per member, FR-I12 dedup per member.
//
// Real PostGIS via Testcontainers + a real tmp dir for storage; the BullMQ
// queue is stubbed.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BadRequestException } from "@nestjs/common";
import type { Queue } from "bullmq";
import { strToU8, zipSync } from "fflate";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GpxRepository } from "../../src/gpx/gpx.repository.js";
import { GpxService } from "../../src/gpx/gpx.service.js";
import { GpxStorageService } from "../../src/gpx/gpx-storage.service.js";
import type { ImportCount } from "../../src/gpx/import-count.service.js";
import { UploadsService } from "../../src/gpx/uploads.service.js";
import { gpxReader, makeUser } from "./integration-helpers.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

const SAMPLE_GPX = new URL(
  "../../../../packages/shared/test/fixtures/sample-pq.gpx",
  import.meta.url,
);

// A parking waypoint for the fixture's GCAAA111 (PQ naming: PK + code tail).
const WPTS = `<?xml version="1.0" encoding="utf-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/0" version="1.0" creator="zip test">
<wpt lat="52.0912" lon="5.1215"><name>PKAAA111</name><desc>Parking</desc><sym>Parking Area</sym></wpt>
</gpx>`;

describe("GPX zip upload (FR-I21)", () => {
  let pg: PostgresFixture;
  let dir: string;
  let ownerId: string;
  let service: UploadsService;
  let caches: string;
  const queueStub = { add: vi.fn().mockResolvedValue(undefined) };
  // The hourly count has its own tests (import-limits).
  const countStub = {
    reserve: vi.fn().mockResolvedValue("hour"),
    giveBack: vi.fn().mockResolvedValue(undefined),
  };

  const pqZip = (cachesXml = caches) =>
    zipSync({
      // Waypoints first in the archive: the server must still ingest it last.
      "4242-wpts.gpx": strToU8(WPTS),
      "4242.gpx": strToU8(cachesXml),
      "readme.txt": strToU8("not a gpx"),
    });

  beforeAll(async () => {
    pg = await startPostgres();
    dir = await mkdtemp(join(tmpdir(), "gctp-zip-int-"));
    caches = await readFile(SAMPLE_GPX, "utf8");
    service = new UploadsService(
      new GpxService(
        new GpxRepository(pg.db),
        new GpxStorageService(dir),
        queueStub as unknown as Queue,
        gpxReader,
      ),
      gpxReader,
      countStub as unknown as ImportCount,
    );
  });

  beforeEach(async () => {
    ownerId = await makeUser(pg.db);
  });

  afterAll(async () => {
    await stopPostgres(pg);
    await rm(dir, { recursive: true, force: true });
  });

  it("ingests caches before waypoints, one result and one upload row per member", async () => {
    const { files } = await service.uploadZip(ownerId, "4242.zip", pqZip());

    expect(files.map((f) => [f.name, f.kind, f.status])).toEqual([
      ["4242.gpx", "caches", "done"],
      ["4242-wpts.gpx", "waypoints", "done"],
    ]);
    expect(files[0]!.result!.stats.total).toBe(2);
    expect(files[1]!.result!.waypointsInserted).toBe(1);

    const uploads = await pg.db
      .selectFrom("gpx_uploads")
      .select(["filename", "status"])
      .where("owner_id", "=", ownerId)
      .orderBy("uploaded_at")
      .execute();
    expect(uploads).toEqual([
      { filename: "4242.gpx", status: "parsed" },
      { filename: "4242-wpts.gpx", status: "parsed" },
    ]);

    // The -wpts file replaced GCAAA111's waypoints with its one parking spot
    // (PQ semantics), which only works because the caches landed first.
    const forAaa = await pg.db
      .selectFrom("additional_waypoints as w")
      .innerJoin("caches as c", "c.id", "w.cache_id")
      .select(["w.type", "w.note"])
      .where("c.owner_id", "=", ownerId)
      .where("c.code", "=", "GCAAA111")
      .execute();
    expect(forAaa).toEqual([{ type: "parking", note: "Parking" }]);
  });

  it("re-uploading the same zip is a duplicate per member", async () => {
    await service.uploadZip(ownerId, "4242.zip", pqZip());
    const { files } = await service.uploadZip(ownerId, "4242.zip", pqZip());
    expect(files.map((f) => f.result?.duplicate)).toEqual([true, true]);
  });

  it("reports a member that fails to parse and still ingests the rest", async () => {
    await service.uploadZip(ownerId, "4242.zip", pqZip());
    const bad = zipSync({
      // Sniffs as a GPX, but the parser throws on the unclosed comment.
      "broken.gpx": strToU8(`<gpx>\n<wpt lat="1" lon="1"></wpt><!-- `),
      "ok-wpts.gpx": strToU8(WPTS.replace("zip test", "zip test 2")),
    });
    const { files } = await service.uploadZip(ownerId, "bad.zip", bad);
    expect(files.find((f) => f.name === "broken.gpx")).toMatchObject({
      status: "error",
      result: null,
    });
    expect(files.find((f) => f.name === "ok-wpts.gpx")?.status).toBe("done");
  });

  it("rejects a corrupt zip with 400", async () => {
    await expect(
      service.uploadZip(
        ownerId,
        "x.zip",
        new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
