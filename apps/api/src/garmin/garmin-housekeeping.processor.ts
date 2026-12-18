// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Processor, WorkerHost } from "@nestjs/bullmq";
import type { Job } from "bullmq";
import { QUEUE_GARMIN_HOUSEKEEPING } from "../queues/queue.tokens.js";
import {
  GarminService,
  JOB_FOLLOW_UP,
  JOB_FORGET,
  JOB_RECONCILE,
} from "./garmin.service.js";

/**
 * Forget users at the Garmin sync service; reconcile daily (ADR-0052); the
 * follow-up syncs after an activity on a watch (FR-D3).
 */
@Processor(QUEUE_GARMIN_HOUSEKEEPING)
export class GarminHousekeepingProcessor extends WorkerHost {
  constructor(private readonly service: GarminService) {
    super();
  }

  async process(
    job: Job<{ userId?: string; attempt?: number }>,
  ): Promise<unknown> {
    if (job.name === JOB_FORGET && job.data.userId) {
      await this.service.forget(job.data.userId);
      return { forgotten: true };
    }
    if (job.name === JOB_FOLLOW_UP && job.data.userId) {
      return {
        imported: await this.service.followUp(
          job.data.userId,
          job.data.attempt ?? 0,
        ),
      };
    }
    if (job.name === JOB_RECONCILE) {
      return { forgotten: await this.service.reconcile() };
    }
    return null;
  }
}
