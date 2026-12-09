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
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { Devices } from "@gctp/shared";
import { Public } from "../auth/public.decorator.js";
import { DevicePairingService } from "./device-pairing.service.js";

const PAIR_THROTTLE = { default: { limit: 10, ttl: 60_000 } } as const;
// The device polls every 5 s for up to 10 minutes; leave room, refuse floods.
const POLL_THROTTLE = { default: { limit: 30, ttl: 60_000 } } as const;

/**
 * The device side of pairing (FR-D1, RFC 8628). Pre-auth by nature — the device
 * has no credential yet — so both routes are `@Public()` and in the normative
 * public inventory (FR-P11). Neither reveals anything about a user: `pair`
 * creates an unapproved code, `token` only answers the holder of a device code.
 */
@ApiTags("devices")
@Controller("device/v1")
export class DevicePairingController {
  constructor(private readonly pairing: DevicePairingService) {}

  @Post("pair")
  @Public()
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle(PAIR_THROTTLE)
  @ApiOperation({
    summary: "Device: start pairing — returns the code to show on screen",
  })
  @ApiResponse({
    status: 200,
    description: "userCode, deviceCode, expiresIn, interval.",
  })
  async pair(@Body() body: unknown): Promise<Devices.PairResponse> {
    const parsed = Devices.PairRequest.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException("Invalid pair request");
    return this.pairing.start(parsed.data);
  }

  @Post("token")
  @Public()
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle(POLL_THROTTLE)
  @ApiOperation({
    summary: "Device: poll for the token once the user approved the code",
  })
  @ApiResponse({
    status: 200,
    description: "status pending | expired | ok (+ token, once).",
  })
  async token(@Body() body: unknown): Promise<Devices.TokenResponse> {
    const parsed = Devices.TokenRequest.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid token request");
    return this.pairing.poll(parsed.data);
  }
}
