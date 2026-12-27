// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Body,
  Controller,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from "@nestjs/swagger";
import { GPX_MAX_FILE_BYTES } from "@gctp/shared/gpx";
import { MachineAuth } from "../auth/machine-auth.decorator.js";
import { AccountTurn } from "../file-reading/account-turn.interceptor.js";
import { GpxService, type GpxUploadResult } from "../gpx/gpx.service.js";
import { CurrentIngestActor, IngestAuthGuard } from "./ingest-auth.guard.js";
import type { IngestActor } from "./ingest-token-resolver.js";

/**
 * Machine ingestion API (FR-I14, ADR-0033). Lets a trusted non-browser client
 * (a script, a scheduled job, or an external source adapter) upload GPX cache
 * files with a bearer token instead of a browser session. Owner is the token's
 * actor, not a request-supplied id, so there is no on-behalf-of escape. The
 * heavy lifting (dedup, staleness guard, owner-scoped upsert, precompute) is the
 * existing GpxService, reused unchanged.
 */
@ApiTags("ingest")
@ApiSecurity("bearer")
@MachineAuth()
@UseGuards(IngestAuthGuard)
@Controller("ingest")
export class IngestController {
  constructor(private readonly gpx: GpxService) {}

  @Post("gpx")
  @ApiOperation({
    summary:
      "Machine ingestion of a Groundspeak Pocket Query (or generic) GPX file. Bearer-authenticated; caches are attributed to the token's owner.",
  })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      properties: {
        file: { type: "string", format: "binary" },
        markAsFound: { type: "string", enum: ["true", "false"] },
        force: { type: "string", enum: ["true", "false"] },
        solvedCoordinates: { type: "string", enum: ["true", "false"] },
      },
      required: ["file"],
    },
  })
  @ApiResponse({
    status: 201,
    description:
      "GPX parsed and caches upserted under the token owner. Returns the upload id, counts, and any parser warnings.",
  })
  @ApiResponse({
    status: 429,
    description:
      "`code: too_many_imports`: too many uploads of the owner wait already, or this one waited too long (FR-I25).",
  })
  // The owner's turn and the size limits as in the browser, but no hourly limit.
  @UseInterceptors(
    AccountTurn((req) => req.ingestActor!.ownerId),
    FileInterceptor("file", { limits: { fileSize: GPX_MAX_FILE_BYTES } }),
  )
  async upload(
    @CurrentIngestActor() actor: IngestActor,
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
    return this.gpx.ingest(actor.ownerId, file.originalname, file.buffer, {
      markAsFound,
      force,
      solvedCoordinates,
    });
  }
}
