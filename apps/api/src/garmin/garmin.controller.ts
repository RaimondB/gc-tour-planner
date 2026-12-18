// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  Put,
} from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Garmin } from "@gctp/shared";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthUser } from "../auth/auth.types.js";
import { GarminService } from "./garmin.service.js";

/**
 * The user's Garmin Connect link (FR-A6, ADR-0052). Session + CSRF like every
 * route. The key in `PUT` is passed to the sync service and never stored,
 * logged or returned here.
 */
@ApiTags("garmin")
@Controller("garmin")
export class GarminController {
  constructor(private readonly service: GarminService) {}

  @Get("connection")
  @ApiOperation({ summary: "Is Garmin connected, and how is the sync doing" })
  connection(@CurrentUser() user: AuthUser): Promise<Garmin.GarminConnection> {
    return this.service.connection(user.id);
  }

  @Put("connection")
  @ApiOperation({ summary: "Connect Garmin with a Personal API key" })
  connect(
    @CurrentUser() user: AuthUser,
    @Body() body: unknown,
  ): Promise<Garmin.GarminConnection> {
    const parsed = Garmin.GarminConnectInput.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException("Paste the key and pick its lifetime");
    return this.service.connect(user.id, parsed.data);
  }

  @Delete("connection")
  @HttpCode(204)
  @ApiOperation({ summary: "Disconnect Garmin (imported walks stay)" })
  disconnect(@CurrentUser() user: AuthUser): Promise<void> {
    return this.service.disconnect(user.id);
  }

  @Post("sync")
  @HttpCode(200)
  @ApiOperation({ summary: "Fetch new walks from Garmin now" })
  sync(@CurrentUser() user: AuthUser): Promise<Garmin.SyncResult> {
    return this.service.syncNow(user.id);
  }
}
