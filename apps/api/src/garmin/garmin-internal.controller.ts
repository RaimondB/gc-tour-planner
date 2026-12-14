// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { Garmin } from "@gctp/shared";
import { MachineAuth } from "../auth/machine-auth.decorator.js";
import { GarminSyncGuard } from "./garmin-sync.guard.js";
import { GarminService } from "./garmin.service.js";

/**
 * Where the Garmin sync service hands over new walks (ADR-0052). Not for
 * browsers: bearer `GARMIN_SYNC_TOKEN`, and the edge refuses `/api/internal/*`.
 * Track positions are never logged.
 */
@ApiExcludeController()
@Controller("internal/garmin")
@MachineAuth()
@UseGuards(GarminSyncGuard)
export class GarminInternalController {
  constructor(private readonly service: GarminService) {}

  @Post("walks")
  @HttpCode(200)
  importWalk(@Body() body: unknown): Promise<Garmin.PushResult> {
    const parsed = Garmin.PushedWalk.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid walk");
    return this.service.importPushed(parsed.data);
  }
}
