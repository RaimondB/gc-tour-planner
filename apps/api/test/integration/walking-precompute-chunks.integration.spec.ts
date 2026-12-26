// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Pins how the walking-precompute job talks to OSRM and keeps its work:
//   - it asks /table for the origin's row only (`sources: [0]`), never the full
//     (1+n)² matrix it would throw away;
//   - it saves each chunk of origins as soon as that chunk is routed, so a
//     failure part-way keeps the finished chunks and a retry continues from
//     there instead of starting over;
//   - it reports progress on the BullMQ job (origins and pairs done / total).
// Real PostGIS + an in-memory OSRM; no DB mocks (CLAUDE.md).

import type { ConfigService } from "@nestjs/config";
import type { Job } from "bullmq";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Admin } from "@gctp/shared";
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
import { makeUser } from "./integration-helpers.js";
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

/**
 * OSRM stand-in that records every /table call and can be told to fail from
 * the Nth call on. Honours `sources` the way osrm-routed does: one output row
 * per requested source.
 */
class RecordingOsrm {
  calls: Array<{ coords: [number, number][]; opts: TableOptions | undefined }> =
    [];
  failFromCall = Number.POSITIVE_INFINITY;

  readonly client = {
    table: (
      coords: readonly [number, number][],
      _p: unknown,
      opts?: TableOptions,
    ) => {
      this.calls.push({ coords: [...coords], opts });
      if (this.calls.length >= this.failFromCall) {
        return Promise.reject(new Error("other side closed"));
      }
      const rows = opts?.sources ?? coords.map((_, i) => i);
      return Promise.resolve(
        rows.map((r) =>
          coords.map((c) => {
            const meters = metresBetween(coords[r]!, c);
            return { meters, seconds: Math.round(meters / 1.4) };
          }),
        ),
      );
    },
  } as unknown as OsrmClient;
}

describe("walking precompute: row-only OSRM calls, per-chunk saves, progress", () => {
  let pg: PostgresFixture;
  let ownerId: string;
  let osrm: RecordingOsrm;
  let processor: WalkingPrecomputeProcessor;
  let cacheIds: number[];
  const osrmVersion = new OsrmVersionService();
  // Two origins per chunk → 6 caches make 3 chunks.
  const config = {
    get: (k: string) =>
      k === "PRECOMPUTE_OSRM_CHUNK_ORIGINS" ? "2" : undefined,
  } as unknown as ConfigService;

  function runJob(progress: unknown[]): Promise<WalkingPrecomputeJobResult> {
    const job = {
      data: {
        ownerId,
        newCacheIds: cacheIds,
        reason: "upload",
      } satisfies WalkingPrecomputeJobData,
      updateProgress: (p: unknown) => {
        progress.push(p);
        return Promise.resolve();
      },
    } as unknown as Job<WalkingPrecomputeJobData, WalkingPrecomputeJobResult>;
    return processor.process(job);
  }

  async function legOrigins(): Promise<number[]> {
    const { rows } = await sql<{ id: string }>`
      SELECT DISTINCT from_cache_id::text AS id FROM route_legs
       WHERE from_cache_id IN (${sql.join(cacheIds)})
    `.execute(pg.db);
    return rows.map((r) => Number(r.id)).sort((a, b) => a - b);
  }

  async function legCount(): Promise<number> {
    const { rows } = await sql<{ n: string }>`
      SELECT COUNT(*)::text AS n FROM route_legs
       WHERE from_cache_id IN (${sql.join(cacheIds)})
    `.execute(pg.db);
    return Number(rows[0]!.n);
  }

  async function idsInState(state: string): Promise<number[]> {
    const rows = await pg.db
      .selectFrom("cache_precompute_state")
      .select("cache_id")
      .where("kind", "=", "walking")
      .where("state", "=", state as never)
      .where("cache_id", "in", cacheIds)
      .execute();
    return rows.map((r) => Number(r.cache_id)).sort((a, b) => a - b);
  }

  beforeAll(async () => {
    pg = await startPostgres();
  });

  beforeEach(async () => {
    osrm = new RecordingOsrm();
    processor = new WalkingPrecomputeProcessor(
      new CachesRepository(pg.db),
      new AffectedSetRepository(pg.db),
      new RoutingRepository(pg.db),
      osrmVersion,
      osrm.client,
      new PrecomputeStateRepository(pg.db),
      config,
      new CacheLanduseRepository(pg.db),
    );
    ownerId = await makeUser(pg.db);
    cacheIds = [];
    // Six caches ~300 m apart: everyone is within 4 km of everyone.
    for (let i = 0; i < 6; i += 1) {
      const lng = 5.0 + (i % 3) * 0.0045;
      const lat = 52.0 + Math.floor(i / 3) * 0.0027;
      const row = await pg.db
        .insertInto("caches")
        .values({
          owner_id: ownerId,
          source: "gpx",
          source_id: `GCCHUNK${i}`,
          code: `GCCHUNK${i}`,
          type: "Traditional Cache",
          name: `Chunk ${i}`,
          location: sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`,
          published_location: sql<string>`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`,
          solved: false,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      cacheIds.push(Number(row.id));
    }
  });

  afterAll(async () => {
    await stopPostgres(pg);
  });

  it("keeps the chunks finished before a failure, then continues from there", async () => {
    // Chunk 1 (calls 1–2) succeeds; every call after that fails.
    osrm.failFromCall = 3;
    const progress: unknown[] = [];
    await expect(runJob(progress)).rejects.toThrow("other side closed");

    // Asked for the origin's row only — never the whole matrix.
    for (const c of osrm.calls) expect(c.opts?.sources).toEqual([0]);

    // Chunk 1's two origins are saved (5 legs each) and marked fresh; the
    // other four are failed, not thrown away with the rest of the job.
    const saved = await legOrigins();
    expect(saved).toHaveLength(2);
    expect(await legCount()).toBe(10);
    expect(await idsInState("fresh")).toEqual(saved);
    expect(await idsInState("failed")).toHaveLength(4);

    // Progress reached chunk 1 before the failure.
    const routing = progress.filter(
      (p): p is Admin.WalkingPrecomputeProgress =>
        (p as Admin.WalkingPrecomputeProgress).phase === "routing",
    );
    expect(routing.at(-1)).toMatchObject({
      cachesInScope: 6,
      originsDone: 2,
      originsTotal: 6,
      pairsDone: 10,
      pairsTotal: 30,
    });
  });

  it("a retry asks OSRM only for the origins still missing and reports progress to the end", async () => {
    // The first try fails after chunk 1, as in the test above.
    osrm.failFromCall = 3;
    await expect(runJob([])).rejects.toThrow("other side closed");

    osrm.calls = [];
    osrm.failFromCall = Number.POSITIVE_INFINITY;
    const progress: unknown[] = [];
    const result = await runJob(progress);

    expect(osrm.calls).toHaveLength(4);
    for (const c of osrm.calls) expect(c.opts?.sources).toEqual([0]);
    expect(await legCount()).toBe(30);
    expect(await idsInState("fresh")).toEqual(
      [...cacheIds].sort((a, b) => a - b),
    );
    expect(result).toMatchObject({ pairsFetched: 20, pairsAlreadyFresh: 10 });

    const phases = (progress as Admin.WalkingPrecomputeProgress[]).map(
      (p) => p.phase,
    );
    expect(phases[0]).toBe("scope");
    expect(phases.at(-1)).toBe("done");
    const routing = (progress as Admin.WalkingPrecomputeProgress[]).filter(
      (p) => p.phase === "routing",
    );
    expect(routing.map((p) => p.originsDone)).toEqual([0, 2, 4]);
    expect(routing.at(-1)).toMatchObject({
      originsTotal: 4,
      pairsTotal: 20,
      pairsDone: 20,
    });
  });
});
