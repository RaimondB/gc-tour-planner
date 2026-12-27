// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Injectable, Logger } from "@nestjs/common";
import type { AdventureLabs } from "@gctp/shared";
import { parseGpx } from "@gctp/shared/gpx";
import { AccountFullException } from "../../gpx/gpx.service.js";
import { AdventureLabEnricher } from "./al-enricher.service.js";
import { AdventureLabSyncCoverageRepository } from "./al-sync-coverage.repository.js";
import { initialTiles, splitCircle, type Circle } from "./sync-tiles.js";

/** No single Lab2Gpx request covers more than this radius (time grows with area). */
export const MAX_TILE_RADIUS_M = 5000;
/** Adventures per request; a request that returns this many was cut short. */
export const TILE_LIMIT_ADVENTURES = 100;
/** Requests per sync, at most — a fair-use ceiling. */
export const MAX_REQUESTS = 20;
/** Lab2Gpx fair use: about a second between requests. */
export const REQUEST_PAUSE_MS = 1000;
/** Beyond the area's edge, so an adventure starting just outside is included. */
export const AREA_BUFFER_M = 500;
/** Consecutive failed requests after which the sync stops (upstream down). */
export const MAX_CONSECUTIVE_FAILURES = 3;
/** Below this radius a cut-short circle isn't split further. */
const MIN_TILE_RADIUS_M = 400;

export interface AreaSyncProgress {
  phase: "fetching" | "importing" | "completion";
  /** The request in progress (1-based). */
  requestsDone: number;
  requestsTotal: number;
}

export interface AreaSyncResult {
  importedCaches: number;
  crossedOff: number;
  requests: number;
  /** Every part of the area was fetched completely and stored. */
  complete: boolean;
  /** Null when complete. */
  incompleteReason: AdventureLabs.AdventureLabIncompleteReason | null;
}

/**
 * The user's Adventure Lab area sync (FR-I19, FR-I22, ADR-0049). Fetches the
 * area from Lab2Gpx as circles of at most {@link MAX_TILE_RADIUS_M}, one at a
 * time with a pause; a circle that returns the full adventure limit, or fails,
 * is split into seven smaller ones while the request budget lasts. Each circle
 * fetched completely is recorded as covered; the result says whether the
 * whole area was.
 */
@Injectable()
export class AdventureLabAreaSync {
  private readonly logger = new Logger(AdventureLabAreaSync.name);
  /** Overridable in tests. */
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  constructor(
    private readonly enricher: AdventureLabEnricher,
    private readonly coverage: AdventureLabSyncCoverageRepository,
  ) {}

  async sync(
    ownerId: string,
    area: Circle,
    onProgress?: (p: AreaSyncProgress) => void,
  ): Promise<AreaSyncResult> {
    if (!this.enricher.enabled)
      return {
        importedCaches: 0,
        crossedOff: 0,
        requests: 0,
        complete: false,
        incompleteReason: "area_not_reached",
      };
    const gcUserGuid = await this.enricher.gcUserGuidOf(ownerId);
    const queue = initialTiles(
      { center: area.center, radiusM: area.radiusM + AREA_BUFFER_M },
      MAX_TILE_RADIUS_M,
    );
    let requests = 0;
    let importedCaches = 0;
    let crossedOff = 0;
    let areaReached = true;
    let accountFull = false;
    let failures = 0;
    const progress = (phase: AreaSyncProgress["phase"]) =>
      onProgress?.({
        phase,
        requestsDone: requests,
        requestsTotal: Math.min(MAX_REQUESTS, requests + queue.length),
      });

    while (queue.length > 0) {
      if (requests >= MAX_REQUESTS) {
        areaReached = false;
        break;
      }
      const tile = queue.shift()!;
      if (requests > 0) await this.sleep(REQUEST_PAUSE_MS);
      requests++;
      progress("fetching");
      let fetched: Awaited<ReturnType<AdventureLabEnricher["fetchArea"]>>;
      try {
        fetched = await this.enricher.fetchArea(tile, {
          exactRadius: true,
          limitAdventures: TILE_LIMIT_ADVENTURES,
          userGuid: gcUserGuid,
        });
      } catch (err) {
        // Timeout or network error: a smaller circle is faster.
        this.logger.warn(
          `Lab2Gpx request failed (r=${Math.round(tile.radiusM)} m): ${err instanceof Error ? err.message : String(err)}`,
        );
        fetched = { kind: "error", status: 0 };
      }

      if (fetched.kind === "error") {
        failures++;
        // A timeout or an upstream error may pass for a smaller circle; any
        // other refusal won't.
        const retryable = fetched.status === 0 || fetched.status >= 500;
        if (failures >= MAX_CONSECUTIVE_FAILURES || !retryable) {
          areaReached = false;
          if (failures >= MAX_CONSECUTIVE_FAILURES) break;
          continue;
        }
      } else failures = 0;

      if (fetched.kind === "empty") {
        await this.coverage.record(ownerId, tile);
        continue;
      }
      let cutShort = fetched.kind === "error";
      if (fetched.kind === "ok") {
        progress("importing");
        let r: Awaited<ReturnType<AdventureLabEnricher["importAreaGpx"]>>;
        try {
          r = await this.enricher.importAreaGpx(
            ownerId,
            fetched.gpx,
            gcUserGuid,
            () => progress("completion"),
          );
        } catch (err) {
          if (!(err instanceof AccountFullException)) throw err;
          // Other parts may hold only stages the account has already.
          accountFull = true;
          continue;
        }
        importedCaches += r.importedCaches;
        crossedOff += r.crossedOff;
        cutShort = adventureCount(fetched.gpx) >= TILE_LIMIT_ADVENTURES;
        if (!cutShort) await this.coverage.record(ownerId, tile);
      }
      if (cutShort) {
        if (tile.radiusM / 2 >= MIN_TILE_RADIUS_M)
          queue.unshift(...splitCircle(tile));
        else areaReached = false;
      }
    }
    const incompleteReason = accountFull
      ? "account_full"
      : areaReached
        ? null
        : "area_not_reached";

    this.logger.log(
      `Adventure Lab area sync (owner=${ownerId}, r=${area.radiusM} m): ` +
        `${requests} request(s), ${importedCaches} stage(s) upserted, ` +
        `${crossedOff} crossed off${incompleteReason ? ` — not complete: ${incompleteReason}` : ""}`,
    );
    return {
      importedCaches,
      crossedOff,
      requests,
      complete: incompleteReason === null,
      incompleteReason,
    };
  }
}

/** Distinct adventures in a Lab2Gpx answer (Lab2Gpx's `limit` counts these). */
export function adventureCount(gpx: string): number {
  const ids = new Set<string>();
  for (const c of parseGpx(gpx).caches)
    ids.add(c.adventureId ?? c.code.replace(/\d+$/, ""));
  return ids.size;
}
