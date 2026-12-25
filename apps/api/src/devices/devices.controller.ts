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
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { Devices } from "@gctp/shared";
import type { Request } from "express";
import type { AuthUser } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { DevicePairingService } from "./device-pairing.service.js";

// Bounds guessing of user codes (20^8 space, 10-minute life) by a signed-in user.
const APPROVE_THROTTLE = { default: { limit: 10, ttl: 60_000 } } as const;

/** The signed-in user's paired devices (FR-D1): approve a code, list, revoke. */
@ApiTags("devices")
@Controller("devices")
export class DevicesController {
  constructor(private readonly pairing: DevicePairingService) {}

  @Post("approve")
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  @Throttle(APPROVE_THROTTLE)
  @ApiOperation({
    summary: "Approve the code a device shows and name the device",
  })
  @ApiResponse({
    status: 204,
    description: "Approved; the device collects its token.",
  })
  @ApiResponse({
    status: 404,
    description: "Unknown, expired or already used code.",
  })
  async approve(
    @CurrentUser() user: AuthUser,
    @Body() body: unknown,
    @Req() req: Request,
  ): Promise<void> {
    const parsed = Devices.ApproveDeviceInput.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? "Invalid code",
      );
    }
    await this.pairing.approve(user.id, parsed.data, req.sessionId);
  }

  @Get()
  @ApiOperation({ summary: "List the user's paired devices" })
  async list(@CurrentUser() user: AuthUser): Promise<Devices.DeviceList> {
    return this.pairing.list(user.id);
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiOperation({ summary: "Revoke a device's token" })
  @ApiResponse({ status: 404, description: "No such device." })
  async revoke(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.pairing.revoke(user.id, id);
  }
}
