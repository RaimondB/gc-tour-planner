// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Module } from "@nestjs/common";
import { CachesModule } from "../caches/caches.module.js";
import { DatabaseModule } from "../database/database.module.js";
import { FreshnessModule } from "../freshness/freshness.module.js";
import { SavedToursController } from "./saved-tours.controller.js";
import { SavedToursRepository } from "./saved-tours.repository.js";
import { SavedToursService } from "./saved-tours.service.js";
import { SharedTourController } from "./shared-tour.controller.js";

/** Saving, listing and sharing tours (FR-P1 to FR-P3). Planning is `tours`. */
@Module({
  imports: [DatabaseModule, CachesModule, FreshnessModule],
  controllers: [SavedToursController, SharedTourController],
  providers: [SavedToursService, SavedToursRepository],
  exports: [SavedToursRepository],
})
export class SavedToursModule {}
