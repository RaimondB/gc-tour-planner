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
import {
  defaultIfEmpty,
  finalize,
  fromEvent,
  type Observable,
  of,
  takeUntil,
} from "rxjs";
import { TooManyWaitingError, type TurnLimits, Turns } from "./turns.js";

/** DI token of the {@link Turns} that uploads take, one per account. */
export const ACCOUNT_TURNS = Symbol.for("@gctp/api/file-reading/ACCOUNT_TURNS");

/**
 * A connection without an answer is dropped after 125 s. The slowest import
 * measured took 52 s, so one that waited this long still gets its answer.
 */
const LONGEST_WAIT_MS = 60_000;

export const ACCOUNT_TURN_LIMITS: TurnLimits = {
  // Accounts never wait for each other here.
  total: Infinity,
  perKey: 1,
  maxWaiting: 10,
  maxWaitMs: LONGEST_WAIT_MS,
};

/**
 * One upload at a time per account, from before its body is received until it
 * is answered: `@UseInterceptors(AccountTurn(…), FileInterceptor(…))`. So the
 * files of uploads that wait aren't in memory.
 *
 * A connection that closes before its body is in leaves the queue or gives its
 * turn back, whatever the interceptors in between are doing. Node doesn't always
 * notice a close while a large body is unread; then it does at its turn.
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
      const left = new AbortController();
      // Once the body is in, the upload is imported even if nobody waits for
      // the answer.
      const close = () => {
        if (!req.readableEnded) left.abort();
      };
      if (res.closed) close();
      else res.once("close", close);

      let giveBack: () => void;
      try {
        giveBack = await this.turns.take(accountOf(req), left.signal);
      } catch (err) {
        if (left.signal.aborted) return of(undefined); // nobody to answer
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
      }
      // What comes after this may never answer when the connection closes before
      // the body is in. So don't count on it: stop listening to it then.
      return next
        .handle()
        .pipe(
          takeUntil(
            left.signal.aborted ? of(true) : fromEvent(left.signal, "abort"),
          ),
          defaultIfEmpty(undefined),
          finalize(giveBack),
        );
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
