// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  IMPORT_FILES_PER_HOUR,
  IMPORT_REFUSALS,
  IMPORT_TEXTS,
  IMPORT_WINDOW_MS,
} from "@gctp/shared/gpx";
import type { Redis } from "ioredis";
import { VALKEY } from "../auth/valkey.tokens.js";

/** The account imported its files for this hour. See ImportHourFullFilter. */
export class ImportHourFull extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: IMPORT_REFUSALS.hourFull,
        message: IMPORT_TEXTS.hourFull,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/** The hour that files were counted in; give places back to this one. */
export type ImportHour = string;

/**
 * Counts the files an account imports in an hour, from the first file on
 * (FR-I25). Only the browser's upload endpoints count; Adventure Lab updates,
 * recorded walks and the ingestion API don't.
 */
@Injectable()
export class ImportCount {
  /*
   * KEYS: [key]; ARGV: [files, limit, windowMs, id for a new hour]
   * Returns: [1, id of the hour] or [0, ms until the hour ends].
   */
  private readonly reserveScript = `
    local files = tonumber(ARGV[1])
    local used = tonumber(redis.call('HGET', KEYS[1], 'files') or '0')
    if used >= tonumber(ARGV[2]) then
      return {0, redis.call('PTTL', KEYS[1])}
    end
    if files > 0 and redis.call('EXISTS', KEYS[1]) == 0 then
      redis.call('HSET', KEYS[1], 'hour', ARGV[4])
      redis.call('PEXPIRE', KEYS[1], ARGV[3])
    end
    if files > 0 then redis.call('HINCRBY', KEYS[1], 'files', files) end
    return {1, redis.call('HGET', KEYS[1], 'hour') or ''}
  `;

  /* KEYS: [key]; ARGV: [files, id of the hour they were counted in] */
  private readonly giveBackScript = `
    if redis.call('HGET', KEYS[1], 'hour') == ARGV[2] then
      redis.call('HINCRBY', KEYS[1], 'files', -tonumber(ARGV[1]))
    end
    return 0
  `;

  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  /**
   * Counts `files` in one step. Refuses with {@link ImportHourFull} only when
   * the hour was full already: a zip that has begun is always finished, so the
   * real maximum is a zip's files more, less one.
   */
  async reserve(account: string, files: number): Promise<ImportHour> {
    const [ok, value] = (await this.valkey.eval(
      this.reserveScript,
      1,
      keyOf(account),
      files,
      IMPORT_FILES_PER_HOUR,
      IMPORT_WINDOW_MS,
      randomUUID(),
    )) as [1, string] | [0, number];
    if (ok === 0)
      throw new ImportHourFull(Math.max(1, Math.ceil(value / 1000)));
    return value;
  }

  /** Refuses when the hour is full; counts nothing. */
  async check(account: string): Promise<void> {
    await this.reserve(account, 0);
  }

  /** Files that turned out not to count. Without effect once `hour` is over. */
  async giveBack(
    account: string,
    hour: ImportHour,
    files: number,
  ): Promise<void> {
    if (files === 0) return;
    await this.valkey.eval(this.giveBackScript, 1, keyOf(account), files, hour);
  }
}

const keyOf = (account: string): string => `imports:${account}`;
