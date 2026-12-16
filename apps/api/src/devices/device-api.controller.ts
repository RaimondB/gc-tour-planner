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
  @DeviceScope("device:walks:sync")
  @ApiOperation({
    summary:
      "Device: fetch the user's new walks from Garmin now (after an activity: and again over the next minutes)",
  })
  @ApiResponse({
    status: 200,
    description:
      "Always 200: s ok | not_connected | key_problem | unavailable, n imported, l more tries follow.",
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
  @ApiOperation({
    summary:
      "Device: the tour as a native FIT course (caches as course points)",
  })
  @ApiResponse({
    status: 404,
    description: "Unknown tour, or no course service configured.",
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
