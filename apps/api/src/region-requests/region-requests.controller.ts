// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import type { Request } from "express";
import { RegionRequests } from "@gctp/shared";
import { clientIp, trustCfFromEnv, type IpRequest } from "../auth/client-ip.js";
import { Public } from "../auth/public.decorator.js";
import { TurnstileService } from "../auth/turnstile.service.js";
import { RegionRequestsService } from "./region-requests.service.js";

const COVERAGE_THROTTLE = { default: { limit: 60, ttl: 60_000 } } as const;
// A person asks for a region or two; a flood from one address is refused.
const REQUEST_THROTTLE = { default: { limit: 5, ttl: 3_600_000 } } as const;
const WITHDRAW_THROTTLE = { default: { limit: 10, ttl: 60_000 } } as const;

/**
 * The public coverage map and region requests (FR-R1–R3, ADR-0054). All three
 * routes are `@Public()` — visitors without an account — and in the normative
 * inventory (FR-P11). No email, circle or centre is ever sent back.
 */
@ApiTags("coverage")
@Controller()
export class RegionRequestsController {
  constructor(
    private readonly service: RegionRequestsService,
    private readonly turnstile: TurnstileService,
  ) {}

  @Get("coverage")
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle(COVERAGE_THROTTLE)
  @Header("Cache-Control", "public, max-age=300")
  @ApiOperation({ summary: "Covered regions and the demand for others" })
  @ApiResponse({
    status: 200,
    description: "Region outlines (GeoJSON) and demand per H3 cell.",
  })
  async coverage(): Promise<RegionRequests.Coverage> {
    return this.service.coverage();
  }

  @Post("region-requests")
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle(REQUEST_THROTTLE)
  @ApiOperation({
    summary: "Ask for a region to be supported (a circle + email)",
  })
  @ApiResponse({
    status: 201,
    description: "Stored; the withdraw token, once.",
  })
  @ApiResponse({
    status: 400,
    description: "Invalid input or missing captcha.",
  })
  @ApiResponse({ status: 403, description: "Captcha verification failed." })
  @ApiResponse({
    status: 409,
    description: "This email already asks for 3 regions.",
  })
  @ApiResponse({
    status: 422,
    description: "The whole circle is already covered.",
  })
  @ApiResponse({
    status: 429,
    description: "Too many requests from this address.",
  })
  async request(
    @Req() req: Request,
    @Body() body: unknown,
  ): Promise<RegionRequests.RegionRequestCreated> {
    const parsed = RegionRequests.RegionRequestInput.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    await this.turnstile.verify(
      parsed.data.turnstileToken,
      clientIp(req as unknown as IpRequest, {
        trustCfConnectingIp: trustCfFromEnv(),
      }),
    );
    return this.service.request(parsed.data);
  }

  @Delete("region-requests/:token")
  @Public()
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  @Throttle(WITHDRAW_THROTTLE)
  @ApiOperation({ summary: "Withdraw a region request by its token" })
  @ApiResponse({
    status: 204,
    description: "Withdrawn (also for a token that isn't known).",
  })
  async withdraw(@Param("token") token: string): Promise<void> {
    if (token.length > 100) throw new BadRequestException("Invalid token");
    await this.service.withdraw(token);
  }
}
