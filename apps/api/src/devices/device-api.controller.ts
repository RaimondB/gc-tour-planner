// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { Devices } from "@gctp/shared";
import { MachineAuth } from "../auth/machine-auth.decorator.js";
import {
  CurrentDevice,
  DeviceAuthGuard,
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
  constructor(private readonly tours: DeviceToursService) {}

  @Get("tours")
  @ApiOperation({
    summary: "Device: the user's saved tours, newest first, compact rows",
  })
  async list(
    @CurrentDevice() device: DeviceActor,
  ): Promise<Devices.DeviceTourList> {
    return this.tours.list(device.userId);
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
