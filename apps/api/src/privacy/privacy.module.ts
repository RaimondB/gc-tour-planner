// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { DatabaseModule } from "../database/database.module.js";
import { GpxModule } from "../gpx/gpx.module.js";
import { PrivacyController } from "./privacy.controller.js";
import { privacyConfigProvider } from "./privacy.config.js";
import { PrivacyRepository } from "./privacy.repository.js";
import { ConsentPurgeRegistry, PrivacyService } from "./privacy.service.js";

/** Privacy controls: policy notice, consents, export, account deletion (ADR-0045). */
@Module({
  imports: [DatabaseModule, AuthModule, GpxModule],
  controllers: [PrivacyController],
  providers: [
    PrivacyRepository,
    PrivacyService,
    ConsentPurgeRegistry,
    privacyConfigProvider,
  ],
  exports: [ConsentPurgeRegistry, PrivacyService],
})
export class PrivacyModule {}
