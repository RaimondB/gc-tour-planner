// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConflictException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Queue } from "bullmq";
import { cellToLatLng } from "h3-js";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RegionRequestsRepository } from "../../src/region-requests/region-requests.repository.js";
import {
  RegionRequestsService,
  retentionCutoff,
} from "../../src/region-requests/region-requests.service.js";
import {
  startPostgres,
  stopPostgres,
  type PostgresFixture,
} from "./postgres-fixture.js";

/** A lon/lat box as a `.poly` file. */
function boxPoly(name: string, w: number, s: number, e: number, n: number) {
  return `${name}\n1\n ${w} ${s}\n ${e} ${s}\n ${e} ${n}\n ${w} ${n}\n ${w} ${s}\nEND\nEND\n`;
}

describe("coverage map + region requests (FR-R1–R4, PostGIS via Testcontainers)", () => {
  let pg: PostgresFixture;
  let repo: RegionRequestsRepository;
  let service: RegionRequestsService;
  let dir: string;
  const queue = {
    upsertJobScheduler: async () => undefined,
  } as unknown as Queue;

  // "alpha" covers lon 5–7, lat 51–53; other regions are added per test.
  async function writeRegion(path: string, poly: string) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, `${path}.poly`), poly);
  }
  const ask = (email: string, lat: number, lon: number, radiusKm: number) =>
    service.request({ email, consent: true, lat, lon, radiusKm });

  beforeAll(async () => {
    pg = await startPostgres();
    repo = new RegionRequestsRepository(pg.db);
    service = new RegionRequestsService(repo, queue);
    dir = await mkdtemp(join(tmpdir(), "coverage-"));
  }, 120_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
    await stopPostgres(pg);
  });

  beforeEach(async () => {
    await sql`DELETE FROM region_requests`.execute(pg.db);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir);
    await writeRegion("europe/alpha", boxPoly("alpha", 5, 51, 7, 53));
    expect(await service.loadCoverage(dir)).toBe(1);
  });

  it("loads the outlines osm-prep downloaded, and drops a region no longer there (FR-R1)", async () => {
    await writeRegion("europe/beta-land", boxPoly("beta", 2, 51, 4.6, 53));
    expect(await service.loadCoverage(dir)).toBe(2);
    let { regions } = await service.coverage();
    expect(regions.map((r) => [r.region, r.name])).toEqual([
      ["europe/alpha", "Alpha"],
      ["europe/beta-land", "Beta Land"],
    ]);
    expect(regions[0]!.geometry.type).toBe("MultiPolygon");

    await rm(join(dir, "europe/beta-land.poly"));
    await service.loadCoverage(dir);
    ({ regions } = await service.coverage());
    expect(regions.map((r) => r.region)).toEqual(["europe/alpha"]);

    // Proper names from the copy of Geofabrik's index, when osm-prep kept one.
    await writeFile(
      join(dir, "geofabrik-index.json"),
      JSON.stringify({
        features: [
          {
            properties: {
              name: "Alpha-Land",
              urls: {
                poly: "https://download.geofabrik.de/europe/alpha/alpha.poly",
              },
            },
          },
        ],
      }),
    );
    await service.loadCoverage(dir);
    expect((await service.coverage()).regions[0]!.name).toBe("Alpha-Land");

    // Without the directory (dev), the coverage stays as it was.
    expect(await service.loadCoverage(join(dir, "missing"))).toBe(0);
    expect((await service.coverage()).regions).toHaveLength(1);
  });

  it("loads a clipped region's outline, exported from its boundary relation (ADR-0055)", async () => {
    // What osm-prep writes for `europe/gamma/delta=r1`: `osmium export` of
    // the relation and its members (a closed member way comes out too).
    const ring = (x0: number, y0: number, x1: number, y1: number) => [
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
        [x0, y0],
      ],
    ];
    await mkdir(join(dir, "europe/gamma"), { recursive: true });
    await writeFile(
      join(dir, "europe/gamma/delta.geojson"),
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "a2",
            geometry: {
              type: "Polygon",
              coordinates: ring(12, 55, 12.1, 55.1),
            },
            properties: { boundary: "administrative" },
          },
          {
            type: "Feature",
            id: "a3",
            geometry: {
              type: "MultiPolygon",
              coordinates: [ring(12, 55, 14, 56)],
            },
            properties: { name: "Delta län", "name:en": "Delta County" },
          },
        ],
      }),
    );
    expect(await service.loadCoverage(dir)).toBe(2);
    const { regions } = await service.coverage();
    expect(regions.map((r) => [r.region, r.name])).toEqual([
      ["europe/alpha", "Alpha"],
      ["europe/gamma/delta", "Delta County"],
    ]);
    // A circle wholly inside the clipped region is covered.
    await expect(ask("c@example.org", 55.5, 13, 10)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it("refuses a circle that is wholly covered, accepts one reaching past the edge (FR-R2)", async () => {
    await expect(ask("a@example.org", 52, 6, 20)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    // Centre inside alpha, 0.1° (~7 km) from its west edge: asks for beyond it.
    await expect(ask("a@example.org", 52, 5.1, 20)).resolves.toMatchObject({
      withdrawToken: expect.any(String),
    });
    const row = await pg.db
      .selectFrom("region_requests")
      .select(["covered_at_request", "consent_version", "withdraw_hash"])
      .executeTakeFirstOrThrow();
    expect(row.covered_at_request).toBeGreaterThan(0.5);
    expect(row.covered_at_request).toBeLessThan(1);
    expect(row.withdraw_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the database refuses a circle more than 100 km across", async () => {
    await expect(
      sql`INSERT INTO region_requests (email, center, radius_m, withdraw_hash, consent_version)
          VALUES ('x@example.org', ST_MakePoint(3, 52)::geography, 50001, 'h', 'v')`.execute(
        pg.db,
      ),
    ).rejects.toThrow(/check/);
  });

  it("one email: an overlapping circle replaces the old one, at most 3 live requests (FR-R2)", async () => {
    await ask("Walker@example.org", 52, 3, 10);
    await ask("walker@example.org", 52.05, 3.05, 10); // overlaps → replaces
    expect(await repo.counts()).toEqual({ total: 1, emails: 1 });
    await ask("walker@example.org", 48, 2, 10);
    await ask("walker@example.org", 45, 5, 10);
    await expect(ask("walker@example.org", 40, -3, 10)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(await repo.counts()).toEqual({ total: 3, emails: 1 });
  });

  it("withdraws by the token, and quietly ignores one it doesn't know (FR-R2)", async () => {
    const { withdrawToken } = await ask("w@example.org", 52, 3, 10);
    await service.withdraw("not-a-token");
    expect((await repo.counts()).total).toBe(1);
    await service.withdraw(withdrawToken);
    expect((await repo.counts()).total).toBe(0);
  });

  it("public demand counts distinct emails per cell, outside the covered regions, without emails (FR-R3)", async () => {
    await ask("a@example.org", 52, 3, 10);
    await ask("b@example.org", 52, 3, 5);
    await ask("c@example.org", 52, 5.1, 30); // reaches into alpha
    const { demand } = await service.coverage();
    expect(Math.max(...demand.map((d) => d.count))).toBe(2);
    expect(demand[0]!.boundary.length).toBeGreaterThanOrEqual(7); // closed hexagon
    for (const { h3: cell } of demand) {
      const [lat, lon] = cellToLatLng(cell);
      const insideAlpha = lon > 5 && lon < 7 && lat > 51 && lat < 53;
      expect(insideAlpha, cell).toBe(false);
    }
    expect(JSON.stringify(demand)).not.toContain("@");
  });

  it("a request a new region now covers is ready for its one email, then deleted (FR-R4)", async () => {
    await ask("ready@example.org", 52, 3, 20);
    await ask("edge@example.org", 52, 5.1, 20); // already mostly covered: never "ready" by itself
    await ask("far@example.org", 45, 5, 20);
    expect((await service.adminSummary()).ready).toBe(0);

    // beta adjoins alpha (lon 2–5): both circles are now covered.
    await writeRegion("europe/beta", boxPoly("beta", 2, 51, 5, 53));
    await service.loadCoverage(dir);

    const summary = await service.adminSummary();
    expect(summary).toMatchObject({ total: 3, emails: 3, ready: 2 });
    const csv = await service.readyCsv();
    expect(csv).toContain('"ready@example.org"');
    expect(csv).toContain('"edge@example.org"'); // beta closed the gap at alpha's edge
    expect(csv).not.toContain("far@example.org");
    const ids = csv
      .split("\n")
      .slice(1)
      .map((l) => l.split(",")[0]!);
    expect(await service.markNotified(ids)).toBe(2);
    expect((await repo.counts()).total).toBe(1);
  });

  it("deletes requests past the 24-month retention (FR-R4)", async () => {
    await ask("old@example.org", 52, 3, 10);
    await ask("new@example.org", 45, 5, 10);
    const now = new Date();
    const old = new Date(retentionCutoff(now).getTime() - 86_400_000);
    await pg.db
      .updateTable("region_requests")
      .set({ created_at: old })
      .where("email", "=", "old@example.org")
      .execute();
    expect(await service.purge(now)).toBe(1);
    const left = await pg.db
      .selectFrom("region_requests")
      .select("email")
      .execute();
    expect(left.map((r) => r.email)).toEqual(["new@example.org"]);
  });
});
