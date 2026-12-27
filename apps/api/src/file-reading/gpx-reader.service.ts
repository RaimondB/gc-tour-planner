// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { extname } from "node:path";
import { Logger, type OnModuleDestroy } from "@nestjs/common";
import { IMPORT_TEXTS } from "@gctp/shared/gpx";
import { Piscina } from "piscina";
import type {
  GpxReading,
  OpenedZip,
  ReadingResult,
  ReadingTask,
  TrackReading,
  Unreadable,
  ZipMemberReading,
} from "./reading.worker.js";
import { Turns } from "./turns.js";

export interface ReadingLimits {
  memoryMb: number;
  timeoutMs: number;
}

/**
 * A realistic file of the largest size allowed (64 MB) needs about 370 MB of
 * heap; it failed with 256 and worked with 512.
 */
export const READING_LIMITS: ReadingLimits = {
  memoryMb: 768,
  timeoutMs: 30_000,
};

/** Without work for this long, the worker stops and frees its memory. */
const IDLE_MS = 60_000;

/**
 * Reads uploaded files in a worker thread, so that the API keeps answering
 * (ADR-0014). One file at a time, with the accounts in rotation. A file that
 * needs too much time or memory is `unreadable`; the next one gets a new worker.
 *
 * A pool of its own, not the planner's: a large file doesn't hold up a plan,
 * and the memory limit holds for reading only.
 */
export class GpxReader implements OnModuleDestroy {
  private readonly logger = new Logger(GpxReader.name);
  private readonly pool: Piscina;
  private readonly turns = new Turns({
    total: 1,
    perKey: 1,
    // Who waits here is limited before: by the turns of uploads, and by the
    // queue of the Adventure Lab updates.
    maxWaiting: Infinity,
    maxWaitMs: Infinity,
  });

  constructor(private readonly limits: ReadingLimits = READING_LIMITS) {
    this.pool = new Piscina({
      // `.js` in a build, `.ts` when a test runs the source.
      filename: new URL(
        `./reading.worker${extname(import.meta.url)}`,
        import.meta.url,
      ).href,
      minThreads: 0,
      maxThreads: 1,
      idleTimeout: IDLE_MS,
      resourceLimits: { maxOldGenerationSizeMb: limits.memoryMb },
    });
  }

  /**
   * Reads a GPX file with caches or waypoints. Bytes are handed over, not
   * copied: the caller's `gpx` is empty afterwards, and a `read` answer has it.
   */
  readGpx(
    account: string,
    gpx: string | Uint8Array,
    known: string[] = [],
  ): Promise<GpxReading> {
    const bytes = ownBytes(gpx);
    return this.read(account, { kind: "gpx", gpx: bytes, known }, bytes);
  }

  /** Lists a zip's GPX files. The caller's `zip` is empty afterwards. */
  openZip(account: string, zip: Uint8Array): Promise<OpenedZip> {
    const bytes = ownBytes(zip);
    return this.read(account, { kind: "open-zip", zip: bytes }, bytes);
  }

  /** Reads one file of a zip from {@link openZip}. */
  readZipMember(
    account: string,
    zip: Uint8Array,
    path: string,
    opts: { known: string[]; postponeWaypoints: boolean },
  ): Promise<ZipMemberReading | Unreadable> {
    return this.read(account, { kind: "zip-member", zip, path, ...opts });
  }

  /** Reads a recorded walk. The caller's `gpx` is empty afterwards. */
  readTrack(account: string, gpx: string | Uint8Array): Promise<TrackReading> {
    const bytes = ownBytes(gpx);
    return this.read(account, { kind: "track", gpx: bytes }, bytes);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.destroy();
  }

  private read<T extends ReadingResult>(
    account: string,
    task: ReadingTask,
    handOver?: Uint8Array<ArrayBuffer>,
  ): Promise<T | Unreadable> {
    return this.turns.run(account, async () => {
      const signal = AbortSignal.timeout(this.limits.timeoutMs);
      try {
        const result = (await this.pool.run(task, {
          signal,
          transferList: handOver ? [handOver.buffer] : [],
        })) as T;
        if (result.status === "unreadable" && result.detail)
          this.logger.warn(`damaged file: ${result.detail}`);
        return result;
      } catch (err) {
        const outOfMemory =
          (err as { code?: string }).code === "ERR_WORKER_OUT_OF_MEMORY";
        if (!signal.aborted && !outOfMemory) throw err;
        this.logger.warn(
          `reading stopped: ${outOfMemory ? "out of memory" : "too slow"}`,
        );
        return { status: "unreadable", message: IMPORT_TEXTS.tooSlow };
      }
    });
  }
}

/**
 * Bytes with a buffer of their own, which can be handed over. A small Buffer
 * is a part of one that Node shares with others: that one is copied.
 */
function ownBytes(gpx: string | Uint8Array): Uint8Array<ArrayBuffer> {
  const bytes = typeof gpx === "string" ? Buffer.from(gpx, "utf8") : gpx;
  return bytes.buffer instanceof ArrayBuffer &&
    bytes.byteLength === bytes.buffer.byteLength
    ? (bytes as Uint8Array<ArrayBuffer>)
    : new Uint8Array(bytes);
}
