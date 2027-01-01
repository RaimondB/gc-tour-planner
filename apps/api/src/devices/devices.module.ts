// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { CachesModule } from "../caches/caches.module.js";
import { DatabaseModule } from "../database/database.module.js";
import { GarminModule } from "../garmin/garmin.module.js";
import { SavedToursModule } from "../saved-tours/saved-tours.module.js";
import { courseServiceProvider } from "./course-service.client.js";
import { DeviceApiController } from "./device-api.controller.js";
import { DeviceAuthGuard } from "./device-auth.guard.js";
import { DevicePairingController } from "./device-pairing.controller.js";
import { DevicePairingService } from "./device-pairing.service.js";
import { DeviceToursService } from "./device-tours.service.js";
import { DevicesController } from "./devices.controller.js";
import { DevicesRepository } from "./devices.repository.js";

/** Garmin companion: device pairing + the compact device API (ADR-0043); walk sync via GarminModule. */
@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    SavedToursModule,
    GarminModule,
    CachesModule,
  ],
  controllers: [
    DevicePairingController,
    DevicesController,
    DeviceApiController,
  ],
  providers: [
    DevicesRepository,
    DevicePairingService,
    DeviceAuthGuard,
    DeviceToursService,
    courseServiceProvider,
  ],
})
export class DevicesModule {}
