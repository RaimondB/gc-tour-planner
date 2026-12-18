// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { createHash } from "node:crypto";
import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { type Observable, of } from "rxjs";
import { FreshnessRepository } from "./freshness.repository.js";

/** A new API build or restart changes every tag: new fields reach the client. */
const BOOT = `${process.pid}-${Date.now()}`;

/**
 * Freshness check for the user's tour and walk reads (ADR-0053): the ETag is
 * the user's data version, so a client asking `If-None-Match` with it gets
 * `304 Not Modified` before the read is built — data is only fetched when
 * there is something new. `Cache-Control: private, no-cache` makes the
 * browser (and the service worker's fetch) ask every time and keep the body.
 * The 304 itself comes from Express (`res.send` checks the same `req.fresh`).
 */
@Injectable()
export class FreshnessInterceptor implements NestInterceptor {
  constructor(private readonly repo: FreshnessRepository) {}

  async intercept(
    ctx: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const http = ctx.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    if (req.method !== "GET" || !req.user) return next.handle();
    const version = await this.repo.version(req.user.id);
    const tag = createHash("sha256")
      .update(`${BOOT}|${req.user.id}|${version}`)
      .digest("base64url")
      .slice(0, 22);
    res.setHeader("ETag", `W/"${tag}"`);
    res.setHeader("Cache-Control", "private, no-cache");
    return req.fresh ? of(null) : next.handle();
  }
}
