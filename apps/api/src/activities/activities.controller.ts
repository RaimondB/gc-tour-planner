// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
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
import { Activities } from "@gctp/shared";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthUser } from "../auth/auth.types.js";
import { AccountTurn } from "../file-reading/account-turn.interceptor.js";
import { FreshnessInterceptor } from "../freshness/freshness.interceptor.js";
import { ActivitiesService } from "./activities.service.js";

/** A day's walk recorded every second is a few MB of GPX. */
const MAX_TRACK_BYTES = 25 * 1024 * 1024;

/** The account's turn, then the body. Walks have no hourly limit (FR-I25). */
const UPLOAD_INTERCEPTORS = [
  AccountTurn((req) => req.user!.id),
  FileInterceptor("file", { limits: { fileSize: MAX_TRACK_BYTES } }),
];

const TOO_MANY_RESPONSE = {
  status: 429,
  description:
    "`code: too_many_imports`: too many uploads of the account wait already, or this one waited too long (FR-I25).",
};

const fileBody = (extra: Record<string, unknown> = {}) => ({
  schema: {
    type: "object",
    properties: { file: { type: "string", format: "binary" }, ...extra },
    required: ["file"],
  },
});

/**
 * Imported walks — "activities" in the API (FR-A1–FR-A5, ADR-0044). Session +
 * CSRF like every route; owner-scoped (another user's id is a 404). Request
 * bodies and track positions are never logged.
 */
@ApiTags("activities")
@Controller()
export class ActivitiesController {
  constructor(private readonly service: ActivitiesService) {}

  @Post("activities/preview")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Read a recorded walk (GPX): track, visited caches, matching tours. Stores nothing.",
  })
  @ApiConsumes("multipart/form-data")
  @ApiBody(fileBody())
  @ApiResponse({ status: 200, description: "ActivityPreview." })
  @ApiResponse(TOO_MANY_RESPONSE)
  @UseInterceptors(...UPLOAD_INTERCEPTORS)
  async preview(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<Activities.ActivityPreview> {
    return this.service.preview(user.id, trackGpx(file));
  }

  @Post("activities")
  @ApiOperation({
    summary:
      "Store a walk on a saved tour, or as a new ad hoc tour (needs the walks consent)",
  })
  @ApiConsumes("multipart/form-data")
  @ApiBody(
    fileBody({
      tourId: { type: "string", format: "uuid" },
      outcomes: {
        type: "string",
        description: 'JSON: [{ "cacheId": 1, "outcome": "found" }]',
      },
    }),
  )
  @ApiResponse({ status: 201, description: "CreatedActivity." })
  @ApiResponse({ status: 403, description: "No walks consent." })
  @ApiResponse(TOO_MANY_RESPONSE)
  @UseInterceptors(...UPLOAD_INTERCEPTORS)
  async create(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body("tourId") tourId?: string,
    @Body("outcomes") outcomesRaw?: string,
  ): Promise<Activities.CreatedActivity> {
    const gpx = trackGpx(file);
    let outcomes: unknown = [];
    if (outcomesRaw) {
      try {
        outcomes = JSON.parse(outcomesRaw);
      } catch {
        throw new BadRequestException("outcomes must be JSON");
      }
    }
    const fields = Activities.CreateActivityFields.safeParse({
      ...(tourId ? { tourId } : {}),
      outcomes,
    });
    if (!fields.success) throw new BadRequestException(fields.error.flatten());
    return this.service.create(user.id, gpx, "gpx", fields.data);
  }

  @Get("tours/:tourId/activities")
  @UseInterceptors(FreshnessInterceptor)
  @ApiOperation({ summary: "A saved tour's walks with their tracks" })
  @ApiResponse({ status: 200, description: "ActivityDetail[], newest first." })
  async listForTour(
    @CurrentUser() user: AuthUser,
    @Param("tourId", new ParseUUIDPipe()) tourId: string,
  ): Promise<Activities.ActivityDetail[]> {
    return this.service.listForTour(user.id, tourId);
  }

  // Before `activities/:id`, which would take "outings" as an id.
  @Get("activities/outings")
  @UseInterceptors(FreshnessInterceptor)
  @ApiOperation({ summary: "Each walked tour's latest outing, counted" })
  @ApiResponse({
    status: 200,
    description: "TourOuting[]: caches, found, dnf, skipped, pending per tour.",
  })
  async outings(
    @CurrentUser() user: AuthUser,
  ): Promise<Activities.TourOuting[]> {
    return this.service.outings(user.id);
  }

  @Get("activities/:id")
  @UseInterceptors(FreshnessInterceptor)
  @ApiOperation({ summary: "One walk with its track" })
  async get(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
  ): Promise<Activities.ActivityDetail> {
    return this.service.get(user.id, id);
  }

  @Patch("activities/:id")
  @ApiOperation({ summary: "Move a walk to another tour or change outcomes" })
  async update(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<Activities.ActivityDetail> {
    const parsed = Activities.UpdateActivityInput.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.service.update(user.id, id, parsed.data);
  }

  @Delete("activities/:id")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete a walk" })
  async delete(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.service.delete(user.id, id);
  }
}

function trackGpx(file: Express.Multer.File | undefined): Uint8Array {
  if (!file)
    throw new BadRequestException('Multipart field "file" is required');
  if (/\.fit$/i.test(file.originalname) || /\.zip$/i.test(file.originalname))
    throw new BadRequestException(
      "FIT files aren't supported yet — export the walk as GPX.",
    );
  return file.buffer;
}
