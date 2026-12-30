// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiHeader,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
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
import {
  DeviceToursService,
  type CoursePointForm,
} from "./device-tours.service.js";

/** Requests per device token per minute (FR-D2, FR-D3). */
export const DEVICE_LIMITS = {
  tours: 30,
  courses: 60,
  caches: 60,
  places: 60,
  syncs: 6,
} as const;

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

/** An option that is on unless the device sends `0`; only `0` and `1` are known. */
function onUnlessZero(value: string | undefined, name: string): boolean {
  if (value !== undefined && value !== "0" && value !== "1")
    throw new BadRequestException(`Invalid ${name} switch`);
  return value !== "0";
}

/** `?c=` of the course; anything else is refused. */
const COURSE_POINT_FORMS = new Map<string | undefined, CoursePointForm>([
  [undefined, "at-cache"],
  ["0", "none"],
  ["1", "at-cache"],
  ["2", "on-path"],
]);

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
    summary:
      "Device: the user's saved tours, newest (or with X-GCTP-Near closest) first, compact rows",
  })
  @ApiQuery({
    name: "w",
    required: false,
    description:
      "`0`: only tours still to do (the ones a device app keeps); `1`: those plus the done ones.",
  })
  @ApiQuery({
    name: "n",
    required: false,
    description: `At most this many tours per part, 1–${Devices.DEVICE_TOUR_MAX} (default ${Devices.DEVICE_TOUR_DEFAULT}). The whole answer holds at most ${Devices.DEVICE_TOUR_MAX} tours and ${Devices.DEVICE_TOUR_LIST_BYTES} bytes.`,
  })
  @ApiQuery({
    name: "tag",
    required: false,
    description:
      "The `tag` of the list the device holds. If this list would have the same one, the answer is only `{ v: 1, same: true }`; any other value gives the whole list.",
  })
  @ApiResponse({
    status: 200,
    description:
      "t the rows (walks is 1 for a tour done without a walk), all: true when every tour still to do is in it (else absent), tag a code for the content; or only v and same: true.",
  })
  @ApiHeader({
    name: "X-GCTP-Near",
    required: false,
    description:
      "`<lat>,<lon>`: the device's rough position; the tours that start closest come first. Rounded to ~1 km, used only for this sort, never stored or logged.",
  })
  @ApiResponse({
    status: 400,
    description: "`n` out of range or a malformed X-GCTP-Near.",
  })
  async list(
    @CurrentDevice() device: DeviceActor,
    @Query("w") walked?: string,
    @Query("n") count?: string,
    @Headers("x-gctp-near") nearHeader?: string,
    @Query("tag") tag?: string,
  ): Promise<Devices.DeviceTourList | Devices.DeviceTourListSame> {
    const mode = walked === "0" ? "open" : walked === "1" ? "both" : "all";
    let max: number | undefined;
    if (count !== undefined) {
      const n = Devices.DeviceTourCount.safeParse(count);
      if (!n.success) throw new BadRequestException("Invalid tour count");
      max = n.data;
    }
    const near = Devices.parseDeviceNear(nearHeader);
    if (near === "invalid") throw new BadRequestException("Invalid position");
    const list = await this.tours.list(device.userId, mode, { max, near });
    return tag === list.tag ? { v: 1, same: true } : list;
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
  @ApiQuery({
    name: "c",
    required: false,
    description:
      "`0`: without course points, for a device that already holds all the tour's caches as geocaches. `1` (default): one at each cache. `2`: one per cache where you leave the path for it, with its number, for a device that marks the caches themselves (`places`).",
  })
  @ApiResponse({ status: 400, description: "`c` is not 0, 1 or 2." })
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
    @Query("c") coursePointsParam?: string,
  ): Promise<void> {
    const form = COURSE_POINT_FORMS.get(coursePointsParam);
    if (!form) throw new BadRequestException("Invalid course points");
    const fit = await this.tours.courseFit(device.userId, id, form);
    res.type("application/vnd.ant.fit").send(fit);
  }

  @Get("tours/:id/places")
  @UseGuards(ThrottlerGuard)
  @Throttle(perDevice(DEVICE_LIMITS.places))
  @ApiOperation({
    summary:
      "Device: where the tour's caches are, in tour order, for a device that marks them as saved locations (FR-D2.7)",
  })
  @ApiResponse({
    status: 200,
    description:
      "r the tour's rev, c flat lat, lon per cache; null, null for a cache missing from the saved tour.",
  })
  @ApiResponse({ status: 404, description: "Unknown tour." })
  @ApiResponse({
    status: 429,
    description: "Too many requests from this device.",
  })
  async cachePlaces(
    @CurrentDevice() device: DeviceActor,
    @Param("id", new ParseUUIDPipe()) id: string,
  ): Promise<Devices.DeviceCachePlaces> {
    return this.tours.cachePlaces(device.userId, id);
  }

  @Get("tours/:id/caches.gpx")
  @UseGuards(ThrottlerGuard)
  @Throttle(perDevice(DEVICE_LIMITS.caches))
  @ApiOperation({
    summary:
      "Device: the tour's caches as a geocache GPX, for devices that take a GPX download (FR-D2.6)",
  })
  @ApiQuery({
    name: "p",
    required: false,
    description: `The part, from 0 (default 0); at most ${Devices.DEVICE_CACHE_PART} caches each, in tour order.`,
  })
  @ApiQuery({
    name: "h",
    required: false,
    description: "`0`: without hints (default: with each cache's hint).",
  })
  @ApiResponse({
    status: 400,
    description: "`p` is not a part number, or `h` is not 0 or 1.",
  })
  @ApiResponse({
    status: 404,
    description: "Unknown tour, or a part past the end.",
  })
  @ApiResponse({
    status: 429,
    description: "Too many requests from this device.",
  })
  async cachesGpx(
    @CurrentDevice() device: DeviceActor,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Res() res: Response,
    @Query("p") partParam?: string,
    @Query("h") hintsParam?: string,
  ): Promise<void> {
    const part = Devices.DeviceCachePartIndex.safeParse(partParam ?? "0");
    if (!part.success) throw new BadRequestException("Invalid part");
    const gpx = await this.tours.cachesGpx(
      device.userId,
      id,
      part.data,
      onUnlessZero(hintsParam, "hints"),
    );
    // A device that names the stored file after it could replace the tour's
    // earlier file instead of adding a copy (ADR-0059).
    res
      .type("application/gpx+xml; charset=utf-8")
      .attachment(`gctp-tour-${id}-${part.data}.gpx`)
      .send(gpx);
  }
}
