// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { FileReadingModule } from "../file-reading/file-reading.module.js";
import { FreshnessModule } from "../freshness/freshness.module.js";
import { OsmModule } from "../osm/osm.module.js";
import { PrivacyModule } from "../privacy/privacy.module.js";
import { SavedToursModule } from "../saved-tours/saved-tours.module.js";
import { ActivitiesController } from "./activities.controller.js";
import { ActivitiesRepository } from "./activities.repository.js";
import { ActivitiesService } from "./activities.service.js";

/** Imported walks (ADR-0044). Registers the "walks" consent purge. */
@Module({
  imports: [
    DatabaseModule,
    FileReadingModule,
    FreshnessModule,
    SavedToursModule,
    OsmModule,
    PrivacyModule,
  ],
  controllers: [ActivitiesController],
  providers: [ActivitiesRepository, ActivitiesService],
  exports: [ActivitiesService],
})
export class ActivitiesModule {}
