// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  UploadedFile,
  UseFilters,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthUser } from "../auth/auth.types.js";
import {
  GPX_MAX_FILE_BYTES,
  isZipBytes,
  type GpxZipUploadResult,
  type LatestImport,
} from "@gctp/shared/gpx";
import { AccountTurn } from "../file-reading/account-turn.interceptor.js";
import { GpxService, type GpxUploadResult } from "./gpx.service.js";
import { ImportHourFullFilter, ImportHourInterceptor } from "./import-hour.js";
import { UploadsService } from "./uploads.service.js";

/**
 * In front of an upload, in this order: the account's turn, room in its hour,
 * and only then the body (FR-I25).
 */
const UPLOAD_INTERCEPTORS = [
  AccountTurn((req) => req.user!.id),
  ImportHourInterceptor,
  FileInterceptor("file", { limits: { fileSize: GPX_MAX_FILE_BYTES } }),
];

const TOO_MANY_RESPONSE = {
  status: 429,
  description:
    "`code: import_hour_full`: the account imported its files for this hour; `Retry-After` has the seconds to wait. `code: too_many_imports`: too many uploads of the account wait already, or this one waited too long (FR-I25).",
};

@ApiTags("gpx")
@Controller("gpx")
@UseFilters(ImportHourFullFilter)
export class GpxController {
  constructor(
    private readonly service: GpxService,
    private readonly uploads: UploadsService,
  ) {}

  @Get("latest-import")
  @ApiOperation({
    summary:
      "The caller's latest cache import (Adventure Lab syncs excluded), or null (FR-I22)",
  })
  @ApiResponse({
    status: 200,
    description: "`{ latest }`: LatestImport or null.",
  })
  async latestImport(
    @CurrentUser() user: AuthUser,
  ): Promise<{ latest: LatestImport | null }> {
    return { latest: await this.service.latestImport(user.id) };
  }

  @Post("upload")
  @ApiOperation({
    summary: "Upload a Groundspeak Pocket Query (or generic) GPX file",
  })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      properties: {
        file: { type: "string", format: "binary" },
        markAsFound: {
          type: "string",
          enum: ["true", "false"],
          description:
            "Optional manual override. A Groundspeak 'My Finds' Pocket Query is auto-detected (top-level <name>My Finds Pocket Query</name>) and always marked found regardless of this flag. Set 'true' to also mark a regular PQ's caches as found.",
        },
        force: {
          type: "string",
          enum: ["true", "false"],
          description:
            "FR-I12 — bypass the duplicate-file skip. By default a byte-identical re-upload is detected and skipped (response has `duplicate: true`). Set 'true' to re-process the existing stored upload anyway (re-parse + re-upsert; no second copy stored).",
        },
        solvedCoordinates: {
          type: "string",
          enum: ["true", "false"],
          description:
            "Set 'true' when this GPX carries your SOLVED (corrected) coordinates. Groundspeak substitutes corrected coords into the primary <wpt> for caches you've solved with no machine-readable marker, so you assert it here. Every cache in the file is marked solved and its planning location set to the file's coords (Mystery solution or Multi final); the original posted coord is preserved and a normal PQ re-upload won't overwrite the solved location.",
        },
      },
      required: ["file"],
    },
  })
  @ApiResponse({
    status: 201,
    description:
      "GPX parsed and caches upserted. Returns the upload id, counts (caches, waypoints, finds), and any parser warnings.",
  })
  @ApiResponse(TOO_MANY_RESPONSE)
  @UseInterceptors(...UPLOAD_INTERCEPTORS)
  async upload(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body("markAsFound") markAsFoundRaw?: string,
    @Body("force") forceRaw?: string,
    @Body("solvedCoordinates") solvedCoordinatesRaw?: string,
  ): Promise<GpxUploadResult> {
    if (!file)
      throw new BadRequestException('Multipart field "file" is required');
    const markAsFound = markAsFoundRaw === "true" || markAsFoundRaw === "1";
    const force = forceRaw === "true" || forceRaw === "1";
    const solvedCoordinates =
      solvedCoordinatesRaw === "true" || solvedCoordinatesRaw === "1";
    return this.uploads.uploadFile(user.id, file.originalname, file.buffer, {
      markAsFound,
      force,
      solvedCoordinates,
    });
  }

  @Post("upload-zip")
  @ApiOperation({
    summary:
      "Upload a Pocket Query zip (or any zip of GPX files) — FR-I21, ADR-0042",
    description:
      "Each `*.gpx` member is ingested exactly like POST /gpx/upload (own upload row, dedup, raw storage), cache files before waypoint files so a PQ's `-wpts.gpx` attaches to its caches. One result per member; a failing member doesn't stop the rest. Limits: ≤ 20 GPX members, each ≤ 64 MB and together ≤ 128 MB uncompressed.",
  })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      properties: {
        file: { type: "string", format: "binary" },
        markAsFound: { type: "string", enum: ["true", "false"] },
        solvedCoordinates: { type: "string", enum: ["true", "false"] },
      },
      required: ["file"],
    },
  })
  @ApiResponse({
    status: 201,
    description:
      "`{ files: [{ name, kind, status: done|error|rejected, result, message }] }` — `result` has the POST /gpx/upload shape.",
  })
  @ApiResponse({ status: 400, description: "Not a zip, or a corrupt zip." })
  @ApiResponse(TOO_MANY_RESPONSE)
  @UseInterceptors(...UPLOAD_INTERCEPTORS)
  async uploadZip(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body("markAsFound") markAsFoundRaw?: string,
    @Body("solvedCoordinates") solvedCoordinatesRaw?: string,
  ): Promise<GpxZipUploadResult> {
    if (!file)
      throw new BadRequestException('Multipart field "file" is required');
    if (!isZipBytes(file.buffer))
      throw new BadRequestException("The uploaded file is not a zip");
    return this.uploads.uploadZip(user.id, file.originalname, file.buffer, {
      markAsFound: markAsFoundRaw === "true" || markAsFoundRaw === "1",
      solvedCoordinates:
        solvedCoordinatesRaw === "true" || solvedCoordinatesRaw === "1",
    });
  }
}
