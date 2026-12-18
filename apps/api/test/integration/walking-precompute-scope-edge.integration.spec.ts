// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Regression: an in-scope cache's k-NN neighbour can lie outside the job's
// scope (within 4 km of the affected cache, but not of the new one). The job
// loaded coordinates for in-scope caches only, dropped such a neighbour from
// the OSRM request, and then read the row by the original positions — so the
// next destinations got their neighbour's distance and the last ones were
// saved as "no route". Real PostGIS + an in-memory OSRM (CLAUDE.md).

import type { ConfigService } from "@nestjs/config";
import type { Job } from "bullmq";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CachesRepository } from "../../src/caches/caches.repository.js";
import { CacheLanduseRepository } from "../../src/caches/cache-landuse.repository.js";
import { AffectedSetRepository } from "../../src/jobs/walking-precompute/affected-set.repository.js";
import { WalkingPrecomputeProcessor } from "../../src/jobs/walking-precompute/walking-precompute.processor.js";
import type {
  WalkingPrecomputeJobData,
  WalkingPrecomputeJobResult,
} from "../../src/jobs/walking-precompute/walking-precompute.types.js";
import { PrecomputeStateRepository } from "../../src/precompute-state/precompute-state.repository.js";
import { OsrmVersionService } from "../../src/routing/osrm-version.service.js";
import type {
  OsrmClient,
  TableOptions,
} from "../../src/routing/osrm.client.js";
import { RoutingRepository } from "../../src/routing/routing.repository.js";
import {
  type PostgresFixture,
  startPostgres,
  stopPostgres,
} from "./postgres-fixture.js";

function metresBetween(a: [number, number], b: [number, number]): number {
  const R = 6_371_000;
  const meanLat = ((a[1] + b[1]) / 2) * (Math.PI / 180);
  const dLat = (b[1] - a[1]) * (Math.PI / 180);
  const dLng = (b[0] - a[0]) * (Math.PI / 180) * Math.cos(meanLat);
  return Math.round(Math.hypot(dLat, dLng) * R);
}

const osrm = {
  table: (
    coords: readonly [number, number][],
    _p: unknown,
    opts?: TableOptions,
  ) => {
    const rows = opts?.sources ?? coords.map((_, i) => i);
    return Promise.resolve(
      rows.map((r) =>
        coords.map((c) => {
          // 1.25 × straight line, so a leg's value says which pair it is.
          const meters = Math.round(metresBetween(coords[r]!, c) * 1.25);
          return { meters, seconds: Math.round(meters / 1.4) };
        }),
      ),
    );
  },
} as unknown as OsrmClient;

describe("walking precompute: neighbours outside the job's scope", () => {
  let pg: PostgresFixture;
  let ownerId: string;
  let processor: WalkingPrecomputeProcessor;
  const ids: Record<string, number> = {};
  // Along one parallel at lat 52 (1° lng ≈ 68.6 km): N new; A affected,
  // 3.0 km from N; B 2.0 km beyond A (5.0 km from N, outside the 4 km scope),
  // so A's neighbours in distance order are [B, N].
  const at: Record<string, [number, number]> = {
    N: [5.0, 52.0],
    A: [5.0 + 3.0 / 68.6, 52.0],
    B: [5.0 + 5.0 / 68.6, 52.0],
  };

  async function leg(from: string, to: string) {
    return pg.db
      .selectFrom("route_legs")
      .select(["meters", "source"])
      .where("from_cache_id", "=", ids[from]!)
      .where("to_cache_id", "=", ids[to]!)
      .executeTakeFirst();
  }

  beforeAll(async () => {
    pg = await startPostgres();
    processor = new WalkingPrecomputeProcessor(
      new CachesRepository(pg.db),
      new AffectedSetRepository(pg.db),
      new RoutingRepository(pg.db),
      new OsrmVersionService(),
      osrm,
      new PrecomputeStateRepository(pg.db),
      { get: () => undefined } as unknown as ConfigService,
      new CacheLanduseRepository(pg.db),
    );
    const u = await pg.db
      .insertInto("users")
      .values({ email: "scope-edge@gctp.local", display_name: "Edge" })
      .returning("id")
      .executeTakeFirstOrThrow();
    ownerId = u.id;
    for (const [name, [lng, lat]] of Object.entries(at)) {
      const row = await pg.db
        .insertInto("caches")
        .values({
          owner_id: ownerId,
          source: "gpx",
          source_id: `GCEDGE${name}`,
          code: `GCEDGE${name}`,
          type: "Traditional Cache",
          name,
          location: sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`,
          published_location: sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`,
          solved: false,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      ids[name] = Number(row.id);
    }
  });

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("saves each leg with its own distance, not its neighbour's", async () => {
    const job = {
      data: {
        ownerId,
        newCacheIds: [ids.N!],
        reason: "upload",
      } satisfies WalkingPrecomputeJobData,
      updateProgress: () => Promise.resolve(),
    } as unknown as Job<WalkingPrecomputeJobData, WalkingPrecomputeJobResult>;
    await processor.process(job);

    const expected = (a: string, b: string) =>
      Math.round(metresBetween(at[a]!, at[b]!) * 1.25);
    const aToN = await leg("A", "N");
    expect(aToN?.source).toBe("table");
    expect(Number(aToN?.meters)).toBeCloseTo(expected("A", "N"), 0);
    const aToB = await leg("A", "B");
    expect(aToB?.source).toBe("table");
    expect(Number(aToB?.meters)).toBeCloseTo(expected("A", "B"), 0);
  });
});
