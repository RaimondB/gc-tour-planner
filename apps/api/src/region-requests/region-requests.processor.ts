// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Processor, WorkerHost } from "@nestjs/bullmq";
import type { Job } from "bullmq";
import { QUEUE_REGION_REQUESTS } from "../queues/queue.tokens.js";
import { JOB_PURGE, RegionRequestsService } from "./region-requests.service.js";

/** Daily: re-read the coverage outlines, delete requests past retention (FR-R1, FR-R4). */
@Processor(QUEUE_REGION_REQUESTS)
export class RegionRequestsProcessor extends WorkerHost {
  constructor(private readonly service: RegionRequestsService) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    if (job.name === JOB_PURGE) return this.service.daily();
    return null;
  }
}
