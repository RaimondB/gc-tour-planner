// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Module } from "@nestjs/common";
import { ActivitiesModule } from "../activities/activities.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { PrivacyModule } from "../privacy/privacy.module.js";
import { deviceSyncCooldownProvider } from "./device-sync-cooldown.js";
import { GarminHousekeepingProcessor } from "./garmin-housekeeping.processor.js";
import { GarminInternalController } from "./garmin-internal.controller.js";
import { garminSyncProvider } from "./garmin-sync.client.js";
import { GarminSyncGuard } from "./garmin-sync.guard.js";
import { GarminController } from "./garmin.controller.js";
import { GarminService } from "./garmin.service.js";

/** Automatic walk import from Garmin Connect via the separate sync service (ADR-0052). */
@Module({
  imports: [ActivitiesModule, AuthModule, PrivacyModule],
  controllers: [GarminController, GarminInternalController],
  providers: [
    garminSyncProvider,
    deviceSyncCooldownProvider,
    GarminSyncGuard,
    GarminService,
    GarminHousekeepingProcessor,
  ],
  exports: [GarminService],
})
export class GarminModule {}
