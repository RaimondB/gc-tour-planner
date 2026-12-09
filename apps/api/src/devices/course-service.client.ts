// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { type Provider } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { CourseRequest } from "./course-geometry.js";

/**
 * Client for the optional FIT course service (ADR-0043 §6). That service is a
 * separate program outside this repository (it uses Garmin's FIT SDK under its
 * own licence); this repo owns only the HTTP contract:
 *   POST {base}/course.fit  body: CourseRequest  →  application/vnd.ant.fit
 * Unset `FIT_COURSE_SERVICE_URL` → no FIT courses (the device route answers 404).
 */
export const COURSE_SERVICE = Symbol.for("@gctp/api/devices/COURSE_SERVICE");

export interface CourseService {
  /** false when no course service is configured. */
  readonly enabled: boolean;
  fit(req: CourseRequest): Promise<Buffer>;
}

export class CourseServiceError extends Error {}

export class HttpCourseService implements CourseService {
  constructor(private readonly base: string | null) {}

  get enabled(): boolean {
    return this.base !== null;
  }

  async fit(req: CourseRequest): Promise<Buffer> {
    if (!this.base)
      throw new CourseServiceError("no course service configured");
    const res = await fetch(`${this.base}/course.fit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok)
      throw new CourseServiceError(`course service answered ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
}

export const courseServiceProvider: Provider = {
  provide: COURSE_SERVICE,
  inject: [ConfigService],
  useFactory: (config: ConfigService): CourseService => {
    const raw = config.get<string>("FIT_COURSE_SERVICE_URL")?.trim();
    return new HttpCourseService(raw ? raw.replace(/\/+$/, "") : null);
  },
};
