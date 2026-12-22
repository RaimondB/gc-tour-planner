// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The hint backfill (FR-I1): stored uploads are read oldest export first, so
// the newest file's hint wins; a file without the hint element leaves it; a
// missing file is counted and skipped; only `hint` changes on the row; and a
// user's upload only touches that user's caches. Real PostGIS + a temp
// uploads dir.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gpx } from "@gctp/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GpxStorageService } from "../../src/gpx/gpx-storage.service.js";
import { GpxRepository } from "../../src/gpx/gpx.repository.js";
import { backfillHints } from "../../src/gpx/hint-backfill.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

function pq(hint: string): string {
  return `<?xml version="1.0"?>
    <gpx xmlns="http://www.topografix.com/GPX/1/0"
         xmlns:groundspeak="http://www.groundspeak.com/cache/1/0/1">
      <wpt lat="52.0" lon="5.0">
        <name>GCBACKF</name>
        <groundspeak:cache id="1" available="True" archived="False">
          <groundspeak:name>Backfill test</groundspeak:name>
          <groundspeak:type>Traditional Cache</groundspeak:type>
          ${hint}
        </groundspeak:cache>
      </wpt>
    </gpx>`;
}

const hintEl = (text: string) =>
  `<groundspeak:encoded_hints>${text}</groundspeak:encoded_hints>`;

describe("hint backfill from stored uploads (FR-I1)", () => {
  let pg: PostgresFixture;
  let dir: string;
  let repo: GpxRepository;
  let storage: GpxStorageService;
  let ownerId: string;
  let otherId: string;

  beforeAll(async () => {
    pg = await startPostgres();
    dir = await mkdtemp(join(tmpdir(), "gctp-hint-backfill-"));
    repo = new GpxRepository(pg.db);
    storage = new GpxStorageService(dir);
    const ids: string[] = [];
    for (const email of ["backfill-a@gctp.local", "backfill-b@gctp.local"]) {
      ids.push(
        (
          await pg.db
            .insertInto("users")
            .values({ email, display_name: email })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id,
      );
    }
    [ownerId, otherId] = ids as [string, string];
  }, 120_000);

  afterAll(async () => {
    await stopPostgres(pg);
    await rm(dir, { recursive: true, force: true });
  });

  /** A parsed upload whose raw file is `xml`, exported at `exportedAt`. */
  async function storedUpload(
    userId: string,
    xml: string,
    exportedAt: string | null,
    { writeFile = true } = {},
  ): Promise<string> {
    const id = await repo.insertReceivedUpload(userId, "test.gpx");
    if (writeFile) {
      const { sizeBytes, sha256 } = await storage.save(id, xml);
      await repo.markRawStored(id, sizeBytes, sha256);
    } else {
      await repo.markRawStored(id, 1, "0".repeat(64));
    }
    await pg.db
      .updateTable("gpx_uploads")
      .set({
        status: "parsed",
        exported_at: exportedAt ? new Date(exportedAt) : null,
      })
      .where("id", "=", id)
      .execute();
    return id;
  }

  async function importWithoutHint(userId: string): Promise<number> {
    const parsed = Gpx.parseGpx(pq(""));
    const res = await repo.upsertFromGpx(
      userId,
      parsed.caches,
      parsed.waypoints,
      null,
    );
    return res.cacheIdByCode.get("GCBACKF")!;
  }

  const row = (id: number) =>
    pg.db
      .selectFrom("caches")
      .select(["hint", "last_seen_at", "name"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  it("fills the newest file's hint and changes nothing else", async () => {
    const mine = await importWithoutHint(ownerId);
    const theirs = await importWithoutHint(otherId);
    const before = await row(mine);
    expect(before.hint).toBeNull();

    // Inserted newest first: the order must come from the export time.
    await storedUpload(ownerId, pq(hintEl("Nieuw")), "2026-12-10T00:00:00Z");
    await storedUpload(ownerId, pq(""), "2026-12-11T00:00:00Z");
    await storedUpload(ownerId, pq(hintEl("Oud")), "2026-12-01T00:00:00Z");
    await storedUpload(ownerId, pq(hintEl("Kwijt")), "2026-12-12T00:00:00Z", {
      writeFile: false,
    });

    const lines: string[] = [];
    const result = await backfillHints(repo, storage, (l) => lines.push(l));
    expect(result).toEqual({ uploads: 4, unreadable: 1, cachesUpdated: 1 });
    expect(lines).toHaveLength(1);

    const after = await row(mine);
    expect(after.hint).toBe("Nieuw");
    expect(after.last_seen_at).toEqual(before.last_seen_at);
    expect(after.name).toBe(before.name);
    // Another user's cache with the same code is not touched.
    expect((await row(theirs)).hint).toBeNull();

    // Re-running changes nothing.
    expect((await backfillHints(repo, storage)).cachesUpdated).toBe(0);
  });
});
