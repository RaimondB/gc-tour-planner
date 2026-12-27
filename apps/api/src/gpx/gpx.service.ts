// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { InjectQueue } from "@nestjs/bullmq";
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import {
  type GpxFileKind,
  type GpxUploadResult,
  type GpxZipMemberResult,
  IMPORT_TEXTS,
  type LatestImport,
  MAX_CACHES_PER_ACCOUNT,
  MAX_ORIGINALS_BYTES,
  type ParsedGpx,
  type UploadStats,
} from "@gctp/shared/gpx";
import type { Queue } from "bullmq";
import { GpxReader } from "../file-reading/gpx-reader.service.js";
import type { GpxReading, Unreadable } from "../file-reading/reading.worker.js";
import type { WalkingPrecomputeJobData } from "../queues/walking-precompute.types.js";
import { QUEUE_WALKING_PRECOMPUTE } from "../queues/queue.tokens.js";
import {
  type CacheUpsertOutcome,
  GpxRepository,
  type ParsedUpload,
} from "./gpx.repository.js";
import { AL_SYNC_FILENAME } from "./import-names.js";
import { GpxStorageService } from "./gpx-storage.service.js";
import { PhaseTimer } from "./phase-timer.js";

export type { GpxUploadResult } from "@gctp/shared/gpx";

export interface IngestOptions {
  /**
   * Force every cache in the upload to be marked as found by the uploader
   * (idempotent — existing finds aren't disturbed), regardless of the file
   * contents. A Groundspeak "My Finds" Pocket Query is auto-detected and
   * always marked found whether or not this is set; this flag is the manual
   * override for marking a *regular* PQ as found.
   */
  markAsFound?: boolean;
  /**
   * FR-I12 — bypass the duplicate-file skip. When a byte-identical upload
   * already exists, `force` re-processes the *existing* stored upload
   * (re-parse + re-upsert against the same row; no second copy on disk)
   * instead of short-circuiting. No effect when the file is new.
   */
  force?: boolean;
  /**
   * The file carries the user's *solved* (corrected) coordinates — a
   * deliberate assertion, since Groundspeak substitutes corrected coords into
   * the `<wpt>` with no machine-readable marker. Every cache in the upload is
   * marked `solved` and its `location` set to the corrected coord (Mystery
   * solution or Multi final); the original posted coord is preserved in
   * `published_location`. Bypasses the staleness guard.
   */
  solvedCoordinates?: boolean;
}

/** The file would give the account too many caches. */
export class AccountFullException extends BadRequestException {
  constructor() {
    super(IMPORT_TEXTS.accountFull);
  }
}

/**
 * An account with fewer caches does without fresh statistics: comparing a
 * thousand caches with each other takes at most 2 s.
 */
const REFRESH_STATISTICS_FROM_CACHES = 1_000;

@Injectable()
export class GpxService {
  private readonly logger = new Logger(GpxService.name);

  constructor(
    private readonly repo: GpxRepository,
    private readonly storage: GpxStorageService,
    @InjectQueue(QUEUE_WALKING_PRECOMPUTE)
    private readonly walkingQueue: Queue<WalkingPrecomputeJobData>,
    private readonly reader: GpxReader,
  ) {}

  /** The latest cache import (Adventure Lab syncs excluded), FR-I22. */
  async latestImport(ownerId: string): Promise<LatestImport | null> {
    const r = await this.repo.findLatestParsedUpload(ownerId, AL_SYNC_FILENAME);
    return r
      ? {
          filename: r.filename,
          uploadedAt: r.uploadedAt.toISOString(),
          exportedAt: r.exportedAt ? r.exportedAt.toISOString() : null,
          cacheCount: r.parsedCount,
        }
      : null;
  }

  /** Imports one file. When `gpx` is bytes, they are gone afterwards. */
  async ingest(
    ownerId: string,
    filename: string,
    gpx: string | Uint8Array,
    opts: IngestOptions = {},
  ): Promise<GpxUploadResult> {
    const timer = new PhaseTimer();
    const uploads = await this.repo.parsedUploads(ownerId);
    const reading = await this.reader.readGpx(
      ownerId,
      gpx,
      hashesToSkip(uploads, opts),
    );
    timer.mark("read");
    return this.saveReading(ownerId, filename, reading, uploads, opts, timer);
  }

  /**
   * Imports one file of a zip that {@link GpxReader.openZip} opened. Returns
   * the error of a file that can't be imported, and `null` for a waypoint file
   * when those are postponed.
   */
  async ingestZipMember(
    ownerId: string,
    zip: Uint8Array,
    member: { path: string; name: string },
    opts: IngestOptions,
    postponeWaypoints: boolean,
  ): Promise<GpxZipMemberResult | null> {
    const { name } = member;
    let kind: GpxFileKind = "rejected";
    try {
      const timer = new PhaseTimer();
      const uploads = await this.repo.parsedUploads(ownerId);
      const reading = await this.reader.readZipMember(
        ownerId,
        zip,
        member.path,
        { known: hashesToSkip(uploads, opts), postponeWaypoints },
      );
      timer.mark("read");
      if (reading.status === "postponed") return null;
      if (reading.status === "rejected")
        return {
          name,
          kind,
          status: "rejected",
          result: null,
          message: reading.message,
        };
      if ("kind" in reading) kind = reading.kind;
      const result = await this.saveReading(
        ownerId,
        name,
        reading,
        uploads,
        opts,
        timer,
      );
      return { name, kind, status: "done", result, message: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { name, kind, status: "error", result: null, message };
    }
  }

  /**
   * What is done with a file once it is read (FR-I9, FR-I12). A file that was
   * imported before is skipped; with `force` it is saved again on its existing
   * upload, without a second copy on disk. A refused file leaves a `failed`
   * upload without its original.
   */
  private async saveReading(
    ownerId: string,
    filename: string,
    reading: GpxReading,
    uploads: ReadonlyMap<string, ParsedUpload>,
    opts: IngestOptions,
    timer: PhaseTimer,
  ): Promise<GpxUploadResult> {
    if (reading.status === "known") {
      const result = duplicateResult(uploads.get(reading.sha256)!);
      this.logTiming("ingest", filename, result, timer);
      return result;
    }
    const refusal =
      reading.status === "unreadable"
        ? new BadRequestException(reading.message)
        : await this.refusalWhenFull(ownerId, reading.parsed);
    if (reading.status === "unreadable" || refusal !== null) {
      const failed = await this.repo.insertReceivedUpload(ownerId, filename);
      await this.repo.markFailed(
        failed,
        reading.status === "unreadable" ? recorded(reading) : refusal!.message,
      );
      throw refusal!;
    }

    let uploadId = uploads.get(reading.sha256)?.id;
    if (uploadId === undefined) {
      // The row comes first: its id names the original on disk. It stays
      // `received` until everything is saved, so a failure below can be
      // repeated with `reprocess`.
      uploadId = await this.repo.insertReceivedUpload(ownerId, filename);
      const { sizeBytes } = await this.storage.save(
        uploadId,
        reading.gpx,
        reading.sha256,
      );
      await this.repo.markRawStored(uploadId, sizeBytes, reading.sha256);
      timer.mark("store");
    }
    const result = await this.saveParsed(
      ownerId,
      uploadId,
      reading.parsed,
      opts,
      timer,
    );
    await this.removeOldOriginals(ownerId);
    this.logTiming("ingest", filename, result, timer);
    return result;
  }

  /** The refusal of a file that would give the account too many caches. */
  private async refusalWhenFull(
    ownerId: string,
    parsed: ParsedGpx,
  ): Promise<AccountFullException | null> {
    const { stored, added } = await this.repo.countCachesWith(
      ownerId,
      parsed.caches.map((c) => c.sourceId),
    );
    // At the limit, a file that only updates caches is still welcome.
    return added > 0 && stored + added > MAX_CACHES_PER_ACCOUNT
      ? new AccountFullException()
      : null;
  }

  /**
   * Keeps an account's originals within {@link MAX_ORIGINALS_BYTES}: the oldest
   * go. Their caches stay, and so does their hash, so the same file still counts
   * as imported. The import itself is saved by now, so this never fails it: an
   * original that can't be removed now is tried again after the next import.
   */
  private async removeOldOriginals(ownerId: string): Promise<void> {
    try {
      const old = await this.repo.originalsOver(ownerId, MAX_ORIGINALS_BYTES);
      for (const id of old) await this.removeOriginal(id);
    } catch (err) {
      this.logger.warn(`finding old originals failed: ${String(err)}`);
    }
  }

  private async removeOriginal(uploadId: string): Promise<void> {
    try {
      await this.storage.delete(uploadId);
      await this.repo.markOriginalRemoved(uploadId);
    } catch (err) {
      this.logger.warn(
        `removing the original of upload ${uploadId} failed: ${String(err)}`,
      );
    }
  }

  /**
   * Re-parse an already-stored raw upload + re-upsert. Used after the
   * parser learns about a new field (e.g. `disabled`) — the operator
   * can replay the old uploads to backfill without users having to
   * re-upload. The cache upsert path is identical to ingest, so any
   * fields added to `ParsedCache` flow through here automatically.
   *
   * Returns the same shape as `ingest`. The owner check is enforced
   * in the repository — admin can only reprocess their own uploads.
   * (When real multi-user auth lands in M6, this stays per-owner;
   * cross-tenant reprocess would need a separate superuser path.)
   */
  async reprocess(
    ownerId: string,
    uploadId: string,
    opts: IngestOptions = {},
  ): Promise<GpxUploadResult> {
    const meta = await this.repo.findUploadByOwner(uploadId, ownerId);
    if (!meta) {
      // Same response for "not yours" and "doesn't exist" so a cross-
      // tenant id probe can't tell them apart.
      throw new NotFoundException(`Upload ${uploadId} not found`);
    }
    if (meta.rawSizeBytes === null) {
      throw new BadRequestException(
        `Upload ${uploadId} has no raw bytes stored: its original was removed, or never kept.`,
      );
    }
    let xml: string;
    try {
      xml = await this.storage.read(uploadId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new NotFoundException(
        `Raw file for upload ${uploadId} missing on disk: ${message}`,
      );
    }
    const timer = new PhaseTimer();
    const reading = await this.reader.readGpx(ownerId, xml);
    timer.mark("read");
    if (reading.status !== "read") {
      // Without hashes to skip, it is either read or unreadable.
      if (reading.status === "known") throw new Error("read without hashes");
      // Read before, so its caches are saved: that stays true.
      if (meta.status !== "parsed")
        await this.repo.markFailed(uploadId, recorded(reading));
      throw new BadRequestException(reading.message);
    }
    const refusal = await this.refusalWhenFull(ownerId, reading.parsed);
    if (refusal !== null) throw refusal;
    const result = await this.saveParsed(
      ownerId,
      uploadId,
      reading.parsed,
      opts,
      timer,
    );
    this.logTiming("reprocess", meta.filename, result, timer);
    return result;
  }

  private logTiming(
    op: "ingest" | "reprocess",
    filename: string,
    result: GpxUploadResult,
    timer: PhaseTimer,
  ): void {
    const outcome = result.duplicate
      ? "duplicate"
      : `caches=${result.stats.total} waypoints=${result.waypointsInserted}`;
    this.logger.log(
      `gpx ${op} file="${filename}" ${outcome} ${timer.format()}`,
    );
  }

  /** Saves a file that was read. Both `ingest` and `reprocess` end here. */
  private async saveParsed(
    ownerId: string,
    uploadId: string,
    parsed: ParsedGpx,
    opts: IngestOptions,
    timer: PhaseTimer,
  ): Promise<GpxUploadResult> {
    const exportedAtDate =
      parsed.exportedAt !== null ? new Date(parsed.exportedAt) : null;
    const { insertedOrUpdated, waypointsInserted, cacheIdByCode, outcome } =
      await this.repo.upsertFromGpx(
        ownerId,
        parsed.caches,
        parsed.waypoints,
        exportedAtDate,
        { markSolved: opts.solvedCoordinates === true },
      );
    timer.mark("upsert");

    // Auto-detected "My Finds" PQ marks finds without the user asking;
    // `opts.markAsFound` is the manual override for a regular PQ.
    const shouldMarkFound = parsed.isMyFinds || opts.markAsFound === true;
    let findsRecorded = 0;
    if (shouldMarkFound && cacheIdByCode.size > 0) {
      findsRecorded = await this.repo.recordFinds(
        ownerId,
        Array.from(cacheIdByCode.values()),
        "gpx-finds-import",
      );
    }

    // A pocket query of an area: caches around it that newer imports keep
    // leaving out are probably archived (ADR-0058). Not for My Finds (found
    // caches anywhere — says nothing about an area), solved-coordinate files
    // (a coordinate assertion, not a listing) or Adventure Lab files.
    const listed = parsed.caches.filter((c) => c.type !== "Adventure Lab");
    let probablyArchived = { marked: 0, cleared: 0, deleted: 0 };
    if (
      !parsed.isMyFinds &&
      opts.solvedCoordinates !== true &&
      listed.length > 0
    ) {
      await this.refreshStatisticsFor(ownerId);
      timer.mark("statistics");
      probablyArchived = await this.repo.judgeProbablyArchived(
        ownerId,
        bboxOf(listed.map((c) => c.location)),
      );
      timer.mark("stale");
    }

    await this.repo.markParsed(uploadId, insertedOrUpdated, exportedAtDate);
    const stats = {
      ...buildUploadStats(parsed, outcome),
      probablyArchived: {
        marked: probablyArchived.marked,
        removed: probablyArchived.deleted,
      },
    };
    timer.mark("finish");

    // Fire-and-forget enqueue. The job IDs are not surfaced to the upload
    // response because the user shouldn't wait for them — the bull-board
    // dashboard is the operator's view, and `/admin/jobs` summary tile
    // shows aggregate progress. We log enqueue failures (e.g. Valkey down)
    // but don't fail the upload: the caches are saved, the precompute can
    // be re-triggered manually from /admin/jobs.
    if (cacheIdByCode.size > 0) {
      const newCacheIds = Array.from(cacheIdByCode.values());
      void this.enqueuePrecompute(ownerId, newCacheIds);
    }

    return {
      uploadId,
      cachesUpserted: insertedOrUpdated,
      waypointsInserted,
      findsRecorded,
      warnings: parsed.warnings,
      stats,
      myFinds: parsed.isMyFinds,
      duplicate: false,
    };
  }

  /**
   * Lets Postgres know of the caches just saved, when judging them would be
   * slow otherwise. While it expects hardly any caches of this account, it
   * compares each cache in the area with all of the account's instead of looking
   * around it on the map: 50 s for 5,000 caches, against 2 s. It keeps
   * statistics by itself too, but only some time after a big change.
   *
   * What Postgres expects decides, not the size of the import: an account can
   * also grow by many small files, and one it knows needs no refresh.
   */
  private async refreshStatisticsFor(ownerId: string): Promise<void> {
    try {
      const { stored, expected } =
        await this.repo.storedAndExpectedCaches(ownerId);
      if (stored < REFRESH_STATISTICS_FROM_CACHES || expected >= stored / 2)
        return;
      await this.repo.refreshCacheStatistics();
    } catch (err) {
      // The caches are saved: at worst, judging them takes longer.
      this.logger.warn(`refreshing statistics failed: ${String(err)}`);
    }
  }

  /**
   * Enqueue walking-graph precompute for the newly-arrived caches.
   * Landuse is no longer per-upload — it lives in `landuse_polygons` for
   * the entire imported region (ADR-0009). Caches that fall inside the
   * region pick up landuse memberships via the lazy `cache_landuse`
   * populate function on first plan.
   */
  /**
   * Enqueue the walking-precompute re-warm for every cache in the upload.
   * Re-uploaded caches are usually no-ops on the OSRM side (their coords
   * didn't change, so the job's freshness filter skips them), but a solved
   * upload — or a PQ that shifts a cache — moves the coordinate: the upsert
   * deletes those caches' `route_legs` + `cache_landuse` in-transaction
   * (see `relocatedCacheIds`), so they fall back into "missing" and this
   * re-warm recomputes them.
   */
  private async enqueuePrecompute(
    ownerId: string,
    newCacheIds: number[],
  ): Promise<void> {
    try {
      await this.walkingQueue.add("precompute", {
        ownerId,
        newCacheIds,
        reason: "upload",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `walking precompute enqueue failed for owner=${ownerId} (${newCacheIds.length} caches): ${message}. ` +
          `Caches are saved; retry from /admin/jobs.`,
      );
    }
  }
}

/** [west, south, east, north] of the given [lng, lat] points. */
function bboxOf(
  points: readonly (readonly [number, number])[],
): [number, number, number, number] {
  let [w, s] = points[0]!;
  let [e, n] = points[0]!;
  for (const [lng, lat] of points) {
    if (lng < w) w = lng;
    if (lng > e) e = lng;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  }
  return [w, s, e, n];
}

/**
 * FR-I12 — the short-circuit response for a byte-identical re-upload.
 * No work was done: counts are zero, `duplicate` is true, and `uploadId`
 * points at the existing upload (so the client can offer "upload anyway").
 * `stats.exportedAt` echoes the stored upload's PQ timestamp for context.
 */
function duplicateResult(existing: {
  id: string;
  exportedAt: Date | null;
}): GpxUploadResult {
  return {
    uploadId: existing.id,
    cachesUpserted: 0,
    waypointsInserted: 0,
    findsRecorded: 0,
    warnings: [],
    stats: {
      total: 0,
      byType: {},
      disabled: 0,
      archived: 0,
      new: 0,
      updated: 0,
      stale: 0,
      outdated: 0,
      exportedAt:
        existing.exportedAt !== null ? existing.exportedAt.toISOString() : null,
      probablyArchived: { marked: 0, removed: 0 },
    },
    myFinds: false,
    duplicate: true,
  };
}

/**
 * Roll the parser output + the per-row upsert outcome into the FR-I11
 * `UploadStats` shape. Pure function over the in-memory data — no DB
 * round-trips — so it's cheap enough to call on every upload.
 */
function buildUploadStats(
  parsed: ParsedGpx,
  outcome: ReadonlyMap<string, CacheUpsertOutcome>,
): UploadStats {
  const byType: Record<string, number> = {};
  let disabled = 0;
  let archived = 0;
  for (const c of parsed.caches) {
    byType[c.type] = (byType[c.type] ?? 0) + 1;
    // disabled / archived are orthogonal in the parser (see parse.ts:
    // archived caches don't double-count as disabled), so summing
    // each independently doesn't double-count rows.
    if (c.disabled) disabled += 1;
    if (c.archived) archived += 1;
  }
  let nu = 0;
  let upd = 0;
  let stale = 0;
  let outdated = 0;
  for (const o of outcome.values()) {
    if (o === "new") nu += 1;
    else if (o === "updated") upd += 1;
    else {
      stale += 1;
      if (o === "outdated") outdated += 1;
    }
  }
  return {
    total: parsed.caches.length,
    byType,
    disabled,
    archived,
    new: nu,
    updated: upd,
    stale,
    outdated,
    exportedAt: parsed.exportedAt,
    probablyArchived: { marked: 0, removed: 0 },
  };
}

/** Why a file couldn't be read, as its upload's record keeps it. */
function recorded({ message, detail }: Unreadable): string {
  return detail ? `${message} (${detail})` : message;
}

/** FR-I12 — files imported before needn't be parsed, unless with `force`. */
function hashesToSkip(
  uploads: ReadonlyMap<string, ParsedUpload>,
  opts: IngestOptions,
): string[] {
  return opts.force ? [] : [...uploads.keys()];
}
