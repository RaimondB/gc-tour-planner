// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { createHash } from "node:crypto";
import { InjectQueue } from "@nestjs/bullmq";
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import {
  classifyGpxText,
  GPX_SNIFF_BYTES,
  listZipGpxMembers,
  orderGpxFiles,
  parseGpx,
  readZipMember,
  type GpxFileKind,
  type GpxUploadResult,
  type GpxZipMemberResult,
  type GpxZipUploadResult,
  type ParsedGpx,
  type UploadStats,
  type LatestImport,
} from "@gctp/shared/gpx";
import type { Queue } from "bullmq";
import type { WalkingPrecomputeJobData } from "../jobs/walking-precompute/walking-precompute.types.js";
import { QUEUE_WALKING_PRECOMPUTE } from "../queues/queue.tokens.js";
import { type CacheUpsertOutcome, GpxRepository } from "./gpx.repository.js";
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

@Injectable()
export class GpxService {
  private readonly logger = new Logger(GpxService.name);

  constructor(
    private readonly repo: GpxRepository,
    private readonly storage: GpxStorageService,
    @InjectQueue(QUEUE_WALKING_PRECOMPUTE)
    private readonly walkingQueue: Queue<WalkingPrecomputeJobData>,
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

  async ingest(
    ownerId: string,
    filename: string,
    xml: string,
    opts: IngestOptions = {},
  ): Promise<GpxUploadResult> {
    const timer = new PhaseTimer();
    const result = await this.ingestTimed(ownerId, filename, xml, opts, timer);
    this.logTiming("ingest", filename, xml, result, timer);
    return result;
  }

  private async ingestTimed(
    ownerId: string,
    filename: string,
    xml: string,
    opts: IngestOptions,
    timer: PhaseTimer,
  ): Promise<GpxUploadResult> {
    // FR-I12 — hash the bytes once up front. If this owner already has a
    // successfully-parsed upload of the same bytes, skip the work: don't
    // store a second copy, don't re-parse, don't re-upsert. `force`
    // re-processes the *existing* upload instead (no new file on disk).
    const sha256 = createHash("sha256")
      .update(Buffer.from(xml, "utf8"))
      .digest("hex");
    timer.mark("hash");
    const existing = await this.repo.findParsedUploadByHash(ownerId, sha256);
    timer.mark("dedup");
    if (existing) {
      if (!opts.force) return duplicateResult(existing);
      return this.parseAndUpsert(ownerId, existing.id, xml, opts, timer);
    }

    // Insert the upload row first so we have a stable id to name the
    // raw file with. The status is `received` until parse + upsert
    // complete; if anything below throws, the row is left in
    // `received` (and re-runnable via reprocess once the raw is on
    // disk). Errors before `markRawStored` leave no on-disk artifact.
    const uploadId = await this.repo.insertReceivedUpload(ownerId, filename);

    // Persist the raw XML before parsing. This is the whole point of
    // the feature — preserve the original so a future schema bump can
    // reparse without asking the user to re-upload. On filesystem
    // failure we propagate the error (the upload row will linger in
    // `received`; operator can re-upload). We pass the precomputed hash
    // so the bytes aren't re-hashed.
    const { sizeBytes } = await this.storage.save(uploadId, xml, sha256);
    await this.repo.markRawStored(uploadId, sizeBytes, sha256);
    timer.mark("store");

    return this.parseAndUpsert(ownerId, uploadId, xml, opts, timer);
  }

  /**
   * FR-I21 — a Pocket Query zip (`<id>.gpx` caches + `<id>-wpts.gpx`
   * waypoints, or any set of `*.gpx`). Each member goes through `ingest`
   * unchanged (own upload row, dedup, raw storage), cache files before
   * waypoint files so waypoints find their parent caches. Members are
   * inflated one at a time — twice: once to classify, once to ingest — so
   * the peak is one member, not the whole zip. A failing member doesn't stop
   * the rest. Throws `BadRequestException` for a corrupt zip.
   */
  async ingestZip(
    ownerId: string,
    zipName: string,
    zip: Uint8Array,
    opts: IngestOptions = {},
  ): Promise<GpxZipUploadResult> {
    const timer = new PhaseTimer();
    const decoder = new TextDecoder();
    let listing: ReturnType<typeof listZipGpxMembers>;
    try {
      listing = listZipGpxMembers(zip);
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error ? err.message : String(err),
      );
    }
    const classified: { path: string; name: string; kind: GpxFileKind }[] = [];
    const files: GpxZipMemberResult[] = listing.rejected.map((r) => ({
      name: r.name,
      kind: "rejected",
      status: "rejected",
      result: null,
      message: r.reason,
    }));
    for (const m of listing.members) {
      try {
        const head = decoder.decode(
          readZipMember(zip, m.path).subarray(0, GPX_SNIFF_BYTES),
        );
        const c = classifyGpxText(head);
        if (c.kind === "rejected")
          files.push({
            name: m.name,
            kind: "rejected",
            status: "rejected",
            result: null,
            message: c.reason,
          });
        else classified.push({ path: m.path, name: m.name, kind: c.kind });
      } catch (err) {
        files.push(memberError(m.name, "rejected", err));
      }
    }
    timer.mark("unzip");

    const processed: GpxZipMemberResult[] = [];
    for (const m of orderGpxFiles(classified)) {
      try {
        const xml = decoder.decode(readZipMember(zip, m.path));
        processed.push({
          name: m.name,
          kind: m.kind,
          status: "done",
          result: await this.ingest(ownerId, m.name, xml, opts),
          message: null,
        });
      } catch (err) {
        processed.push(memberError(m.name, m.kind, err));
      }
    }
    timer.mark("members");
    this.logger.log(
      `gpx zip file="${zipName}" bytes=${zip.byteLength} members=${listing.members.length} ` +
        `rejected=${files.length} ${timer.format()}`,
    );
    return { files: [...processed, ...files] };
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
        `Upload ${uploadId} has no raw bytes stored — predates the raw-storage feature.`,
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
    timer.mark("read");
    const result = await this.parseAndUpsert(
      ownerId,
      uploadId,
      xml,
      opts,
      timer,
    );
    this.logTiming("reprocess", meta.filename, xml, result, timer);
    return result;
  }

  private logTiming(
    op: "ingest" | "reprocess",
    filename: string,
    xml: string,
    result: GpxUploadResult,
    timer: PhaseTimer,
  ): void {
    const outcome = result.duplicate
      ? "duplicate"
      : `caches=${result.stats.total} waypoints=${result.waypointsInserted}`;
    this.logger.log(
      `gpx ${op} file="${filename}" chars=${xml.length} ${outcome} ${timer.format()}`,
    );
  }

  /**
   * Shared parse + upsert + status-transition path. Both `ingest` and
   * `reprocess` end here once the raw bytes are in hand.
   */
  private async parseAndUpsert(
    ownerId: string,
    uploadId: string,
    xml: string,
    opts: IngestOptions,
    timer: PhaseTimer,
  ): Promise<GpxUploadResult> {
    let parsed: ParsedGpx;
    try {
      parsed = parseGpx(xml);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.repo.markFailed(uploadId, message);
      throw new BadRequestException(`Failed to parse GPX: ${message}`);
    }
    timer.mark("parse");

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

function memberError(
  name: string,
  kind: GpxFileKind,
  err: unknown,
): GpxZipMemberResult {
  const message = err instanceof Error ? err.message : String(err);
  return {
    name,
    kind,
    status: kind === "rejected" ? "rejected" : "error",
    result: null,
    message,
  };
}
