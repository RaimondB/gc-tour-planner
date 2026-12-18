// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { FreshnessInterceptor } from "./freshness.interceptor.js";
import { FreshnessRepository } from "./freshness.repository.js";

/** The freshness check of the user's tour and walk reads (ADR-0053). */
@Module({
  imports: [DatabaseModule],
  providers: [FreshnessRepository, FreshnessInterceptor],
  exports: [FreshnessRepository, FreshnessInterceptor],
})
export class FreshnessModule {}
