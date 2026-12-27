// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { finished, type Readable } from "node:stream";
import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  mixin,
  type NestInterceptor,
  type Type,
} from "@nestjs/common";
import { IMPORT_REFUSALS, IMPORT_TEXTS } from "@gctp/shared/gpx";
import type { Request, Response } from "express";
import { finalize, type Observable, of } from "rxjs";
import { TooManyWaitingError, type TurnLimits, Turns } from "./turns.js";

/** DI token of the {@link Turns} that uploads take, one per account. */
export const ACCOUNT_TURNS = Symbol.for("@gctp/api/file-reading/ACCOUNT_TURNS");

export const ACCOUNT_TURN_LIMITS: TurnLimits = {
  // Accounts never wait for each other here.
  total: Infinity,
  perKey: 1,
  maxWaiting: 10,
  maxWaitMs: 100_000,
};

/**
 * One upload at a time per account, from before its body is received until it
 * is answered: `@UseInterceptors(AccountTurn(…), FileInterceptor(…))`. So the
 * files of uploads that wait aren't in memory.
 *
 * A connection that is closed while it waits leaves the queue. Node doesn't
 * always notice that while a large body is unread; then receiving the body
 * fails at its turn, and the turn goes to the next.
 */
export function AccountTurn(
  accountOf: (req: Request) => string,
): Type<NestInterceptor> {
  @Injectable()
  class AccountTurnInterceptor implements NestInterceptor {
    constructor(@Inject(ACCOUNT_TURNS) private readonly turns: Turns) {}

    async intercept(
      ctx: ExecutionContext,
      next: CallHandler,
    ): Promise<Observable<unknown>> {
      const req = ctx.switchToHttp().getRequest<Request>();
      const res = ctx.switchToHttp().getResponse<Response>();
      const closed = new AbortController();
      const close = () => closed.abort();
      if (res.closed) close();
      res.once("close", close);
      try {
        const giveBack = await this.turns.take(accountOf(req), closed.signal);
        return next.handle().pipe(finalize(giveBack));
      } catch (err) {
        if (closed.signal.aborted) return of(undefined); // nobody to answer
        if (!(err instanceof TooManyWaitingError)) throw err;
        await skipBody(req);
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            code: IMPORT_REFUSALS.tooManyWaiting,
            message: IMPORT_TEXTS.tooManyWaiting,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      } finally {
        res.off("close", close);
      }
    }
  }
  return mixin(AccountTurnInterceptor);
}

/**
 * Receives the rest of a body without keeping it. Do this before refusing an
 * upload: an answer sent while the client still sends can get lost.
 */
export function skipBody(req: Readable): Promise<void> {
  return new Promise((resolve) => {
    finished(req.resume(), { writable: false }, () => resolve());
  });
}
