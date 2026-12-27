// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import {
  type GpxUploadResult,
  type GpxZipMemberResult,
  type GpxZipUploadResult,
  orderGpxFiles,
} from "@gctp/shared/gpx";
import { GpxReader } from "../file-reading/gpx-reader.service.js";
import { GpxService, type IngestOptions } from "./gpx.service.js";
import { ImportCount } from "./import-count.service.js";
import { PhaseTimer } from "./phase-timer.js";

/**
 * What a user uploads in the browser: files that count for the hour (FR-I25),
 * loose or in a zip.
 */
@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);

  constructor(
    private readonly gpx: GpxService,
    private readonly reader: GpxReader,
    private readonly count: ImportCount,
  ) {}

  /** Imports one file. The caller's `gpx` is empty afterwards. */
  async uploadFile(
    ownerId: string,
    filename: string,
    gpx: Uint8Array,
    opts: IngestOptions = {},
  ): Promise<GpxUploadResult> {
    const hour = await this.count.reserve(ownerId, 1);
    const result = await this.gpx.ingest(ownerId, filename, gpx, opts);
    if (result.duplicate) await this.count.giveBack(ownerId, hour, 1);
    return result;
  }

  /**
   * FR-I21 — a Pocket Query zip (`<id>.gpx` caches + `<id>-wpts.gpx`
   * waypoints, or any set of `*.gpx`). Each file is imported like a loose one
   * (own upload row, dedup, raw storage), cache files before waypoint files so
   * waypoints find their parent caches. Files are unzipped one at a time, and a
   * failing one doesn't stop the rest. Throws `BadRequestException` for a
   * corrupt zip. The caller's `zip` is empty afterwards.
   */
  async uploadZip(
    ownerId: string,
    zipName: string,
    zip: Uint8Array,
    opts: IngestOptions = {},
  ): Promise<GpxZipUploadResult> {
    const timer = new PhaseTimer();
    const opened = await this.reader.openZip(ownerId, zip);
    if (opened.status === "unreadable")
      throw new BadRequestException(opened.message);
    const { members, rejected } = opened.listing;
    timer.mark("open");
    const hour = await this.count.reserve(ownerId, members.length);

    const files: GpxZipMemberResult[] = [];
    // Only reading a file tells whether it holds caches or waypoints. So the
    // first round passes over the waypoint files, and the second does those.
    let round = orderGpxFiles(
      members.map((m) => ({ ...m, kind: "caches" as const })),
    );
    for (const postponeWaypoints of [true, false]) {
      const postponed: typeof round = [];
      for (const m of round) {
        const file = await this.gpx.ingestZipMember(
          ownerId,
          opened.zip,
          m,
          opts,
          postponeWaypoints,
        );
        if (file) files.push(file);
        else postponed.push(m);
      }
      round = postponed;
    }
    timer.mark("files");

    await this.count.giveBack(
      ownerId,
      hour,
      files.filter((f) => f.result?.duplicate).length,
    );
    this.logger.log(
      `gpx zip file="${zipName}" bytes=${opened.zip.byteLength} members=${members.length} ` +
        `rejected=${rejected.length} ${timer.format()}`,
    );
    return {
      files: [
        ...files.filter((f) => f.status !== "rejected"),
        ...rejected.map(
          (r): GpxZipMemberResult => ({
            name: r.name,
            kind: "rejected",
            status: "rejected",
            result: null,
            message: r.reason,
          }),
        ),
        ...files.filter((f) => f.status === "rejected"),
      ],
    };
  }
}
