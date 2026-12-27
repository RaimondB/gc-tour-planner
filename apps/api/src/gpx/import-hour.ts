// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  type ArgumentsHost,
  type CallHandler,
  Catch,
  type ExceptionFilter,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { Observable } from "rxjs";
import { skipBody } from "../file-reading/account-turn.interceptor.js";
import { ImportCount, ImportHourFull } from "./import-count.service.js";

/**
 * Refuses an upload when the account's hour is full, before its body is
 * received. Goes after the account's turn, so that a request that waited is
 * judged by the count of that moment.
 */
@Injectable()
export class ImportHourInterceptor implements NestInterceptor {
  constructor(private readonly count: ImportCount) {}

  async intercept(
    ctx: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    await this.count.check(ctx.switchToHttp().getRequest<Request>().user!.id);
    return next.handle();
  }
}

/** Answers {@link ImportHourFull} with when to go on. */
@Catch(ImportHourFull)
export class ImportHourFullFilter implements ExceptionFilter<ImportHourFull> {
  async catch(err: ImportHourFull, host: ArgumentsHost): Promise<void> {
    const http = host.switchToHttp();
    await skipBody(http.getRequest<Request>());
    http
      .getResponse<Response>()
      .status(err.getStatus())
      .setHeader("Retry-After", err.retryAfterSeconds)
      .json(err.getResponse());
  }
}
