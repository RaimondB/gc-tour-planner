// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  ConflictException,
  Injectable,
  Logger,
  UnprocessableEntityException,
  type OnModuleInit,
} from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import type { Queue } from "bullmq";
import { cellToBoundary, cellToLatLng } from "h3-js";
import { Privacy, RegionRequests } from "@gctp/shared";
import { QUEUE_REGION_REQUESTS } from "../queues/queue.tokens.js";
import { demandCells } from "./demand.js";
import { parseOutlineGeoJson, type Outline } from "./geojson-outline.js";
import { parsePoly, toWkt } from "./poly.js";
import { GEOFABRIK_INDEX_FILE, regionNamesFromIndex } from "./region-names.js";
import { RegionRequestsRepository } from "./region-requests.repository.js";

export const JOB_PURGE = "purge";
const PURGE_EVERY_MS = 24 * 3600 * 1000;
/** A request is ready for its one email once this much of it is covered. */
export const READY_FRACTION = 0.9;

export function hashWithdrawToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The retention limit (FR-R4): requests made before this are deleted. */
export function retentionCutoff(now: Date): Date {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - RegionRequests.RETENTION_MONTHS);
  return d;
}

const OUTLINE_EXT = /\.(poly|geojson)$/;

/**
 * Outline files under `dir`, as `[region, path]` (`europe/netherlands`):
 * Geofabrik's `.poly`, or `.geojson` for a region cut from a larger extract
 * (ADR-0055).
 */
async function outlineFiles(dir: string): Promise<[string, string][]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && OUTLINE_EXT.test(e.name))
    .map((e) => {
      const path = join(e.parentPath, e.name);
      return [relative(dir, path).replace(OUTLINE_EXT, ""), path] as [
        string,
        string,
      ];
    })
    .sort(([a], [b]) => a.localeCompare(b));
}
/** An outline file's polygons, and a name when the file carries one. */
async function readOutline(path: string): Promise<Outline> {
  const text = await readFile(path, "utf8");
  return path.endsWith(".geojson")
    ? parseOutlineGeoJson(text)
    : { polygons: parsePoly(text) };
}

/** The coverage map and region requests (FR-R1–R4, ADR-0054). */
@Injectable()
export class RegionRequestsService implements OnModuleInit {
  private readonly log = new Logger(RegionRequestsService.name);
  private readonly coverageDir =
    process.env.COVERAGE_DIR ?? "/osrm-meta/coverage";

  constructor(
    private readonly repo: RegionRequestsRepository,
    @InjectQueue(QUEUE_REGION_REQUESTS) private readonly queue: Queue,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.loadCoverage(this.coverageDir);
    await this.queue
      .upsertJobScheduler(
        JOB_PURGE,
        { every: PURGE_EVERY_MS },
        { name: JOB_PURGE },
      )
      .catch((err: unknown) =>
        this.log.warn(`purge schedule not set: ${(err as Error).message}`),
      );
  }

  /**
   * Replace the covered regions with the outlines osm-prep downloaded next to
   * the extract (FR-R1). Without the directory (dev), the table is left as is.
   */
  async loadCoverage(dir: string): Promise<number> {
    let files: [string, string][];
    try {
      files = await outlineFiles(dir);
    } catch {
      this.log.warn(`no coverage outlines in ${dir}; coverage left unchanged`);
      return 0;
    }
    // Proper names from Geofabrik's index when osm-prep kept a copy.
    const names = await readFile(join(dir, GEOFABRIK_INDEX_FILE), "utf8")
      .then((t) => regionNamesFromIndex(JSON.parse(t)))
      .catch(() => new Map<string, string>());
    const regions = [];
    for (const [region, path] of files) {
      try {
        const outline = await readOutline(path);
        const wkt = toWkt(outline.polygons);
        const name =
          names.get(region) ??
          outline.name ??
          RegionRequests.regionName(region);
        regions.push({ region, name, wkt });
      } catch (err) {
        this.log.warn(`coverage ${region} skipped: ${(err as Error).message}`);
      }
    }
    if (regions.length === 0) {
      this.log.warn(`no readable coverage outlines in ${dir}`);
      return 0;
    }
    await this.repo.replaceCoverage(regions);
    this.log.log(`coverage: ${regions.map((r) => r.region).join(", ")}`);
    return regions.length;
  }

  /** The public map: outlines plus demand outside them (FR-R1, FR-R3). */
  async coverage(): Promise<RegionRequests.Coverage> {
    const regions = (await this.repo.coverage()).map((r) => ({
      region: r.region,
      name: r.name,
      geometry: JSON.parse(
        r.geometry,
      ) as RegionRequests.CoverageRegion["geometry"],
    }));
    const cells = [...demandCells(await this.repo.circles())];
    const covered = await this.repo.pointsCovered(
      cells.map(([cell]) => cellToLatLng(cell)),
    );
    const demand = cells
      .filter((_, i) => !covered[i])
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([h3, count]) => {
        const boundary = cellToBoundary(h3, true) as [number, number][];
        return { h3, count, boundary: [...boundary, boundary[0]!] };
      });
    return { regions, demand };
  }

  /** Store a request; the withdraw token is returned once (FR-R2). */
  async request(
    input: RegionRequests.RegionRequestInput,
  ): Promise<RegionRequests.RegionRequestCreated> {
    const radiusM = input.radiusKm * 1000;
    const { covers, fraction } = await this.repo.circleCoverage(
      input.lat,
      input.lon,
      radiusM,
    );
    if (covers)
      throw new UnprocessableEntityException(
        "This whole area is already covered — you can plan tours there now.",
      );
    const withdrawToken = randomBytes(32).toString("base64url");
    const stored = await this.repo.insert(
      {
        email: input.email.trim(),
        lat: input.lat,
        lon: input.lon,
        radiusM,
        withdrawHash: hashWithdrawToken(withdrawToken),
        consentVersion: Privacy.PRIVACY_VERSION,
        coveredAtRequest: fraction,
      },
      RegionRequests.MAX_REQUESTS_PER_EMAIL,
    );
    if (!stored)
      throw new ConflictException(
        `This email already asks for ${RegionRequests.MAX_REQUESTS_PER_EMAIL} regions; withdraw one first.`,
      );
    return { withdrawToken };
  }

  /** Withdraw by the token; quiet about tokens it doesn't know. */
  async withdraw(token: string): Promise<void> {
    await this.repo.withdraw(hashWithdrawToken(token));
  }

  /**
   * The daily job: re-read the outlines (osm-prep may have fetched them after
   * the api booted — on a first boot it downloads the extracts for minutes),
   * then purge past retention.
   */
  async daily(now = new Date()): Promise<{ regions: number; purged: number }> {
    const regions = await this.loadCoverage(this.coverageDir);
    return { regions, purged: await this.purge(now) };
  }

  async purge(now = new Date()): Promise<number> {
    const n = await this.repo.purgeBefore(retentionCutoff(now));
    if (n > 0) this.log.log(`purged ${n} region request(s) past retention`);
    return n;
  }

  // ---- operator (FR-R4) -------------------------------------------------------

  async adminSummary(): Promise<RegionRequests.AdminRegionRequests> {
    const { total, emails } = await this.repo.counts();
    const { demand } = await this.coverage();
    const top = [...demand]
      .sort((a, b) => b.count - a.count || a.h3.localeCompare(b.h3))
      .slice(0, 20)
      .map(({ h3, count }) => {
        const [lat, lon] = cellToLatLng(h3);
        return { h3, count, lat, lon };
      });
    const ready = (await this.repo.ready(READY_FRACTION)).length;
    return { total, emails, top, ready };
  }

  /** CSV of the requests ready for their one email. */
  async readyCsv(): Promise<string> {
    const rows = await this.repo.ready(READY_FRACTION);
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    return [
      "id,email,lat,lon,diameter_km,covered_pct,requested",
      ...rows.map((r) =>
        [
          r.id,
          esc(r.email),
          r.lat.toFixed(4),
          r.lon.toFixed(4),
          ((2 * r.radius_m) / 1000).toFixed(0),
          Math.round(r.covered_now * 100),
          r.created_at.toISOString().slice(0, 10),
        ].join(","),
      ),
    ].join("\n");
  }

  /** After the operator's email: delete those requests (FR-R4). */
  async markNotified(ids: readonly string[]): Promise<number> {
    return this.repo.deleteByIds(ids);
  }
}
