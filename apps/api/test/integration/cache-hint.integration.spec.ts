// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// The cache hint on import (migration 1790600000000): a file with the hint
// element sets it (NULL when empty), a file without the element leaves the
// stored hint alone, and the device lookup is owner-scoped. Real PostGIS.

import { Gpx } from "@gctp/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { GpxRepository } from "../../src/gpx/gpx.repository.js";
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
        <name>GCHINTX</name>
        <groundspeak:cache id="1" available="True" archived="False">
          <groundspeak:name>Hint test</groundspeak:name>
          <groundspeak:type>Traditional Cache</groundspeak:type>
          ${hint}
        </groundspeak:cache>
      </wpt>
    </gpx>`;
}

describe("cache hint on import (FR-D2.6)", () => {
  let pg: PostgresFixture;
  let ownerId: string;
  let otherId: string;

  beforeAll(async () => {
    pg = await startPostgres();
    for (const email of ["hint-owner@gctp.local", "hint-other@gctp.local"]) {
      const id = (
        await pg.db
          .insertInto("users")
          .values({ email, display_name: email })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      if (email.startsWith("hint-owner")) ownerId = id;
      else otherId = id;
    }
  }, 120_000);

  afterAll(async () => {
    await stopPostgres(pg);
  });

  async function importAs(userId: string, hint: string): Promise<number> {
    const parsed = Gpx.parseGpx(pq(hint));
    const res = await new GpxRepository(pg.db).upsertFromGpx(
      userId,
      parsed.caches,
      parsed.waypoints,
      null,
    );
    return res.cacheIdByCode.get("GCHINTX")!;
  }

  const stored = async (id: number) =>
    (
      await pg.db
        .selectFrom("caches")
        .select("hint")
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).hint;

  it("sets, keeps and clears the hint as the files say", async () => {
    const id = await importAs(
      ownerId,
      "<groundspeak:encoded_hints>Onder de steen</groundspeak:encoded_hints>",
    );
    expect(await stored(id)).toBe("Onder de steen");

    // A file without the element (another exporter) leaves it.
    expect(await importAs(ownerId, "")).toBe(id);
    expect(await stored(id)).toBe("Onder de steen");

    // The owner changed it, then removed it.
    await importAs(
      ownerId,
      "<groundspeak:encoded_hints>Achter de boom</groundspeak:encoded_hints>",
    );
    expect(await stored(id)).toBe("Achter de boom");
    await importAs(
      ownerId,
      "<groundspeak:encoded_hints></groundspeak:encoded_hints>",
    );
    expect(await stored(id)).toBeNull();
  });

  it("looks hints up for the owner only", async () => {
    const mine = await importAs(
      ownerId,
      "<groundspeak:encoded_hints>Mine</groundspeak:encoded_hints>",
    );
    const theirs = await importAs(
      otherId,
      "<groundspeak:encoded_hints>Theirs</groundspeak:encoded_hints>",
    );
    const repo = new CachesRepository(pg.db);
    expect([...(await repo.findHints(ownerId, [mine, theirs]))]).toEqual([
      [mine, "Mine"],
    ]);
  });
});
