// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import type { Response } from "express";
import { Privacy } from "@gctp/shared";
import { AUTH_CONFIG, type AuthConfig } from "../auth/auth.config.js";
import type { AuthUser } from "../auth/auth.types.js";
import { clearAuthCookies } from "../auth/cookies.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { Public } from "../auth/public.decorator.js";
import { PrivacyService } from "./privacy.service.js";

// Account deletion verifies a password: bound guessing like the login route.
const DELETE_THROTTLE = { default: { limit: 5, ttl: 60_000 } } as const;

function purpose(raw: string): Privacy.ConsentPurpose {
  const parsed = Privacy.ConsentPurpose.safeParse(raw);
  if (!parsed.success) throw new BadRequestException("Unknown consent purpose");
  return parsed.data;
}

/** The signed-in user's privacy controls (FR-P13–FR-P16, ADR-0045). Session + CSRF. */
@ApiTags("privacy")
@Controller("privacy")
export class PrivacyController {
  constructor(
    private readonly privacy: PrivacyService,
    @Inject(AUTH_CONFIG) private readonly cfg: AuthConfig,
  ) {}

  /**
   * The deployment's privacy facts for the public /privacy page (FR-P13):
   * public by nature (read before signing up); no user data.
   */
  @Get("policy")
  @Public()
  @ApiOperation({
    summary: "Public: this deployment's privacy facts and enforced retention",
  })
  policy(): Privacy.PolicyFacts {
    return this.privacy.policy();
  }

  @Get("status")
  @ApiOperation({
    summary:
      "Current policy version, the version this user saw, and their consents",
  })
  async status(@CurrentUser() user: AuthUser): Promise<{
    policyVersion: string;
    seenVersion: string | null;
    consents: Privacy.ConsentList;
  }> {
    return {
      policyVersion: Privacy.PRIVACY_VERSION,
      seenVersion: await this.privacy.seenVersion(user.id),
      consents: await this.privacy.consents(user.id),
    };
  }

  @Post("seen")
  @HttpCode(204)
  @ApiOperation({
    summary: "Record that the user has seen this policy version",
  })
  async seen(
    @CurrentUser() user: AuthUser,
    @Body() body: unknown,
  ): Promise<void> {
    const parsed = Privacy.MarkSeenInput.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid version");
    await this.privacy.markSeen(user.id, parsed.data.version);
  }

  @Post("consents/:purpose")
  @ApiOperation({
    summary: "Give consent for a purpose (recorded with the policy version)",
  })
  async grant(
    @CurrentUser() user: AuthUser,
    @Param("purpose") raw: string,
  ): Promise<Privacy.ConsentList> {
    return this.privacy.grant(user.id, purpose(raw));
  }

  @Delete("consents/:purpose")
  @ApiOperation({
    summary: "Withdraw consent; deletes that purpose's data at once",
  })
  @ApiResponse({
    status: 404,
    description: "No consent given for this purpose.",
  })
  async withdraw(
    @CurrentUser() user: AuthUser,
    @Param("purpose") raw: string,
  ): Promise<Privacy.ConsentList> {
    return this.privacy.withdraw(user.id, purpose(raw));
  }

  @Get("export")
  @ApiOperation({ summary: "Download everything stored for the user (JSON)" })
  async export(
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ): Promise<void> {
    const data = await this.privacy.exportData(user.id);
    const day = new Date().toISOString().slice(0, 10);
    res
      .type("application/json")
      .attachment(`gctp-my-data-${day}.json`)
      .send(JSON.stringify(data, null, 2));
  }

  @Post("delete-account")
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  @Throttle(DELETE_THROTTLE)
  @ApiOperation({
    summary: "Delete the account and everything it owns; signs out",
  })
  @ApiResponse({ status: 400, description: "The email doesn't match." })
  @ApiResponse({ status: 403, description: "Password incorrect." })
  async deleteAccount(
    @CurrentUser() user: AuthUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const parsed = Privacy.DeleteAccountInput.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException("Type your account email to confirm");
    await this.privacy.deleteAccount(user.id, parsed.data);
    clearAuthCookies(res, this.cfg);
  }
}
