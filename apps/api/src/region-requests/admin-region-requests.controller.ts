// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { RegionRequests } from "@gctp/shared";
import { AdminGuard } from "../auth/admin.guard.js";
import { RegionRequestsService } from "./region-requests.service.js";

/**
 * The operator's view of region requests (FR-R4): demand, the requests a new
 * region now covers (as CSV, for the one email sent by hand), and deleting
 * them once emailed. Session + `AdminGuard`.
 */
@ApiTags("admin")
@UseGuards(AdminGuard)
@Controller("admin/region-requests")
export class AdminRegionRequestsController {
  constructor(private readonly service: RegionRequestsService) {}

  @Get()
  @ApiOperation({
    summary: "Region requests: counts, top demand, ready to email",
  })
  async summary(): Promise<RegionRequests.AdminRegionRequests> {
    return this.service.adminSummary();
  }

  @Get("ready.csv")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header(
    "Content-Disposition",
    'attachment; filename="region-requests-ready.csv"',
  )
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "Requests a new region now covers, as CSV" })
  async readyCsv(): Promise<string> {
    return this.service.readyCsv();
  }

  @Post("notified")
  @HttpCode(200)
  @ApiOperation({ summary: "Delete the requests that were emailed" })
  @ApiResponse({ status: 200, description: "{ deleted }" })
  async notified(@Body() body: unknown): Promise<{ deleted: number }> {
    const parsed = RegionRequests.MarkNotifiedInput.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return { deleted: await this.service.markNotified(parsed.data.ids) };
  }
}
