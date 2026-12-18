// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { DatabaseModule } from "../database/database.module.js";
import { AdminRegionRequestsController } from "./admin-region-requests.controller.js";
import { RegionRequestsController } from "./region-requests.controller.js";
import { RegionRequestsProcessor } from "./region-requests.processor.js";
import { RegionRequestsRepository } from "./region-requests.repository.js";
import { RegionRequestsService } from "./region-requests.service.js";

/**
 * Coverage map and region requests (FR-R1–R4, ADR-0054). AuthModule for the
 * Turnstile check; the queue is provided globally by QueueModule.
 */
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [RegionRequestsController, AdminRegionRequestsController],
  providers: [
    RegionRequestsRepository,
    RegionRequestsService,
    RegionRequestsProcessor,
  ],
})
export class RegionRequestsModule {}
