// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Inject, Injectable, Logger } from "@nestjs/common";
import { parseGpx } from "@gctp/shared/gpx";
import { AL_SYNC_FILENAME } from "../../gpx/import-names.js";
import { UsersRepository } from "../../auth/users.repository.js";
import { CachesRepository } from "../../caches/caches.repository.js";
import { GpxService } from "../../gpx/gpx.service.js";
import { ADVENTURE_LAB_CONFIG, type AdventureLabConfig } from "./al.config.js";

/** The planning area to enrich: a center point and a radius in metres. */
export interface EnrichArea {
  center: readonly [number, number]; // [lng, lat]
  radiusM: number;
}

export interface EnrichResult {
  /** Stages upserted into the caller's caches (new + updated). */
  importedCaches: number;
  /** Completed AL stages crossed off (FR-I19); 0 when no GC GUID is set. */
  crossedOff: number;
}

/** Extra km fetched beyond the requested radius so edge adventures aren't clipped. */
const DEFAULT_BUFFER_KM = 1;
/**
 * Default cap on **adventures** (Lab2Gpx `limit` counts adventures, not stages —
 * each yields ~5-10 stages). Small by design: the cluster-augment path passes a
 * tiny value; the bulk background import passes a large one.
 */
const DEFAULT_LIMIT_ADVENTURES = 50;
/** Abort the Lab2Gpx call after this so a slow upstream can't stall the caller. */
const FETCH_TIMEOUT_MS = 30_000;

export interface EnrichOptions {
  /** Max adventures to fetch (Lab2Gpx `limit`). Small for augment, large for bulk. */
  limitAdventures?: number;
  /** Extra km beyond `radiusM`. Defaults to 1 km. */
  bufferKm?: number;
  /**
   * The user's public Geocaching account GUID (FR-I19). When set, Lab2Gpx
   * returns per-stage completion (`<sym>…Found</sym>`) so the caller can cross
   * off finished stages. Null/undefined ⇒ no completion data (today's behaviour).
   */
  userGuid?: string | null;
}

/**
 * Server-side Adventure Lab cluster enrichment.
 *
 * Before clustering, fetch the planning area's Adventure Lab stages from
 * Lab2Gpx (which holds the Groundspeak consumer key — we never touch the AL API
 * directly) and import them through the ordinary GPX ingest path. Reusing
 * `GpxService.ingest` is deliberate:
 *   - the stages dedupe against any the user imported manually (same
 *     `source='gpx'`, same Lab2Gpx codes) — no double rows;
 *   - `parseGpx` already extracts the adventure deep-link (FR — Phase 1), so the
 *     "Open in Adventure Lab" popup link works on enriched stages too;
 *   - the ingest path enqueues the walking-precompute re-warm, so the new
 *     stages get OSRM legs for routing.
 *
 * Best-effort: any failure (flag off, upstream down, parse error) logs and
 * returns null — a planning request never fails because enrichment didn't run.
 */
@Injectable()
export class AdventureLabEnricher {
  private readonly logger = new Logger(AdventureLabEnricher.name);

  constructor(
    @Inject(ADVENTURE_LAB_CONFIG)
    private readonly config: AdventureLabConfig,
    private readonly gpx: GpxService,
    private readonly users: UsersRepository,
    private readonly caches: CachesRepository,
  ) {}

  /** Whether the admin flag is on (the request flag alone isn't enough). */
  get enabled(): boolean {
    return this.config.enabled;
  }

  async enrich(
    ownerId: string,
    area: EnrichArea,
    opts: EnrichOptions = {},
    onPhase?: (phase: "fetching" | "importing" | "completion") => void,
  ): Promise<EnrichResult | null> {
    if (!this.config.enabled) return null;
    try {
      // FR-I19: pass the owner's GC GUID so Lab2Gpx returns per-stage
      // completion. Caller-supplied userGuid (e.g. a dedicated sync) wins;
      // otherwise fall back to the stored profile setting.
      const gcUserGuid =
        opts.userGuid ??
        (await this.users.findById(ownerId))?.gcUserGuid ??
        null;
      onPhase?.("fetching");
      const gpx = await this.fetchAreaGpx(area, {
        ...opts,
        userGuid: gcUserGuid,
      });
      if (!gpx) return null;
      onPhase?.("importing");
      return await this.importAreaGpx(ownerId, gpx, gcUserGuid, () =>
        onPhase?.("completion"),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Adventure Lab enrichment failed for owner=${ownerId}: ${message}. ` +
          `Planning continues without lab stages.`,
      );
      return null;
    }
  }

  /** The owner's GC GUID (FR-I19), or null when not set. */
  async gcUserGuidOf(ownerId: string): Promise<string | null> {
    return (await this.users.findById(ownerId))?.gcUserGuid ?? null;
  }

  /**
   * Import one Lab2Gpx answer through the GPX ingest path and, with a GC GUID,
   * cross off the completed stages. Throws on an ingest failure.
   */
  async importAreaGpx(
    ownerId: string,
    gpx: string,
    gcUserGuid: string | null,
    onCompletion?: () => void,
  ): Promise<EnrichResult> {
    const result = await this.gpx.ingest(ownerId, AL_SYNC_FILENAME, gpx, {});
    if (gcUserGuid) onCompletion?.();
    const crossedOff = gcUserGuid
      ? await this.crossOffCompletedStages(ownerId, gpx)
      : 0;
    this.logger.log(
      `Adventure Lab enrichment for owner=${ownerId}: ` +
        `${result.cachesUpserted} stage(s) upserted` +
        (crossedOff > 0
          ? `, ${crossedOff} completed stage(s) crossed off`
          : "") +
        (result.duplicate ? " (unchanged — dedup skip)" : ""),
    );
    return { importedCaches: result.cachesUpserted, crossedOff };
  }

  /**
   * FR-I19: cross off the user's completed Adventure Lab stages. Re-parses the
   * just-ingested GPX, takes every AL stage Lab2Gpx flagged `<sym>…Found</sym>`
   * (the per-stage ground truth — completion is not necessarily in sequence),
   * and marks those caches found for the owner. Additive (never un-finds), so a
   * fully-completed adventure ends up all-found → excluded from clustering and
   * dimmed exactly like any found cache; a partial adventure has only its done
   * stages crossed off. Best-effort: a parse error logs and returns 0.
   */
  private async crossOffCompletedStages(
    ownerId: string,
    gpx: string,
  ): Promise<number> {
    try {
      const foundCodes = parseGpx(gpx)
        .caches.filter((c) => c.found && c.adventureId !== null)
        .map((c) => c.code);
      return await this.caches.markFoundByCodes(ownerId, foundCodes);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Adventure Lab completion cross-off failed for owner=${ownerId}: ${message}`,
      );
      return 0;
    }
  }

  /**
   * POST the area to Lab2Gpx and return the GPX body, or null on a non-OK
   * response / empty body. The request shape matches the documented Lab2Gpx
   * `/download` API (https://github.com/mirsch/lab2gpx/wiki/Api). Public so the
   * adventure_id backfill (FR-I17) can re-fetch an adventure's area and read the
   * fresh `goto/<guid>` deep-links without going through the full ingest path.
   */
  async fetchAreaGpx(
    area: EnrichArea,
    opts: EnrichOptions,
  ): Promise<string | null> {
    try {
      const r = await this.fetchArea(area, opts);
      return r.kind === "ok" ? r.gpx : null;
    } catch (err) {
      this.logger.warn(
        `Lab2Gpx /download failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * POST the area to Lab2Gpx and say what came back: the GPX, `empty` when the
   * area has no Adventure Labs (Lab2Gpx answers that with a 404, not an empty
   * file), or `error` for any other non-OK answer. Throws on a network error
   * or timeout. `exactRadius` sends `radiusM` as is (the area sync's circles);
   * otherwise the radius is rounded up to whole km plus the buffer.
   */
  async fetchArea(
    area: EnrichArea,
    opts: EnrichOptions & { exactRadius?: boolean },
  ): Promise<
    | { kind: "ok"; gpx: string }
    | { kind: "empty" }
    | { kind: "error"; status: number }
  > {
    const [lng, lat] = area.center;
    const radiusKm = opts.exactRadius
      ? Math.round(area.radiusM) / 1000
      : Math.ceil(area.radiusM / 1000) + (opts.bufferKm ?? DEFAULT_BUFFER_KM);
    const body = {
      version: 2,
      locale: "en",
      radius: radiusKm,
      coordinates: { lat, lon: lng },
      limit: opts.limitAdventures ?? DEFAULT_LIMIT_ADVENTURES,
      cacheType: "Lab Cache",
      // "mark" keeps every stage's posted coordinate AND prefixes a *linear*
      // adventure's stage names with "[L] " (the GC IsLinear flag), which the
      // parser reads into `adventureSequential` to drive in-order routing.
      // (Unlike "first", mark never drops stages; unlike "corrected", it leaves
      // coordinates untouched.)
      linear: "mark",
      prefix: "LC",
      stageSeparator: false,
      customCodeTemplate: null,
      // FR-I19: when set, Lab2Gpx annotates each stage with the user's
      // completion (`<sym>…Found</sym>`) so we can cross off finished stages.
      userGuid: opts.userGuid ?? null,
      completionStatuses: ["0", "1", "2"],
      includeQuestion: false,
      includeWaypointDescription: false,
      includeCacheDescription: false,
      excludeOwner: null,
      excludeNames: null,
      excludeUuids: null,
      quirksL4Ctype: false,
      outputFormat: "gpx",
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(`${this.config.apiBaseUrl}/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (res.status === 404) return { kind: "empty" };
      if (!res.ok) {
        this.logger.warn(
          `Lab2Gpx /download returned ${res.status} for ` +
            `(${lat},${lng}) r=${radiusKm}km`,
        );
        return { kind: "error", status: res.status };
      }
      const text = await res.text();
      return text.trim().length > 0
        ? { kind: "ok", gpx: text }
        : { kind: "empty" };
    } finally {
      clearTimeout(timeout);
    }
  }
}
