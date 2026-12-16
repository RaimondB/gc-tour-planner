// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import type { Response } from "express";
import { Devices } from "@gctp/shared";
import { MachineAuth } from "../auth/machine-auth.decorator.js";
import { GarminService } from "../garmin/garmin.service.js";
import {
  CurrentDevice,
  DeviceAuthGuard,
  DeviceScope,
  type DeviceActor,
} from "./device-auth.guard.js";
import { DeviceToursService } from "./device-tours.service.js";

/** Requests per device token per minute (FR-D2, FR-D3). */
export const DEVICE_LIMITS = { tours: 30, courses: 60, syncs: 6 } as const;

/**
 * Counted per device token, not per IP: a leaked token or an app stuck in a
 * loop can't hammer the list, the course service or Garmin (the walk sync asks
 * it with the user's key). Runs after the class's DeviceAuthGuard, which
 * resolves the token.
 */
function perDevice(limit: number) {
  return {
    default: {
      limit,
      ttl: 60_000,
      getTracker: (req: Record<string, unknown>) =>
        `device:${(req.deviceActor as DeviceActor | undefined)?.tokenId ?? "none"}`,
    },
  };
}

/**
 * Compact device API (FR-D2, ADR-0043 §5), reached through the edge path bypass
 * for `/api/device/*`. Bearer device token, no session — `@MachineAuth()` + the
 * device guard, listed in the machine-auth inventory.
 */
@ApiTags("devices")
@Controller("device/v1")
@MachineAuth()
@UseGuards(DeviceAuthGuard)
export class DeviceApiController {
  constructor(
    private readonly tours: DeviceToursService,
    private readonly garmin: GarminService,
  ) {}

  @Get("tours")
  @UseGuards(ThrottlerGuard)
  @Throttle(perDevice(DEVICE_LIMITS.tours))
  @ApiResponse({
    status: 429,
    description: "Too many requests from this device.",
  })
  @ApiOperation({
    summary: "Device: the user's saved tours, newest first, compact rows",
  })
  @ApiQuery({
    name: "w",
    required: false,
    description:
      "`0`: only tours not walked yet (the ones a device app keeps); `1`: those plus the walked ones.",
  })
  async list(
    @CurrentDevice() device: DeviceActor,
    @Query("w") walked?: string,
  ): Promise<Devices.DeviceTourList> {
    const mode = walked === "0" ? "open" : walked === "1" ? "both" : "all";
    return this.tours.list(device.userId, mode);
  }

  @Post("walks/sync")
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle(perDevice(DEVICE_LIMITS.syncs))
  @DeviceScope("device:walks:sync")
  @ApiOperation({
    summary:
      "Device: fetch the user's new walks from Garmin now (after an activity: and again over the next minutes)",
  })
  @ApiResponse({
    status: 200,
    description:
      "s ok | not_connected | key_problem | unavailable, n imported, l more tries follow. 429 when the device sent too many.",
  })
  async syncWalks(
    @CurrentDevice() device: DeviceActor,
    @Body() body: unknown,
  ): Promise<Devices.DeviceSyncResult> {
    const parsed = Devices.DeviceSyncRequest.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException("Invalid sync request");
    return this.garmin.syncFromDevice(device.userId, parsed.data.a === 1);
  }

  @Get("tours/:id/course.fit")
  @UseGuards(ThrottlerGuard)
  @Throttle(perDevice(DEVICE_LIMITS.courses))
  @ApiOperation({
    summary:
      "Device: the tour as a native FIT course (caches as course points)",
  })
  @ApiResponse({
    status: 404,
    description: "Unknown tour, or no course service configured.",
  })
  @ApiResponse({
    status: 429,
    description: "Too many requests from this device.",
  })
  async courseFit(
    @CurrentDevice() device: DeviceActor,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const fit = await this.tours.courseFit(device.userId, id);
    res.type("application/vnd.ant.fit").send(fit);
  }
}
