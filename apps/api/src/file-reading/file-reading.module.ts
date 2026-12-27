// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Module } from "@nestjs/common";
import {
  ACCOUNT_TURN_LIMITS,
  ACCOUNT_TURNS,
} from "./account-turn.interceptor.js";
import { GpxReader } from "./gpx-reader.service.js";
import { Turns } from "./turns.js";

/** Reading uploaded files: the turns and the worker. Imports no feature. */
@Module({
  providers: [
    {
      provide: ACCOUNT_TURNS,
      useFactory: () => new Turns(ACCOUNT_TURN_LIMITS),
    },
    { provide: GpxReader, useFactory: () => new GpxReader() },
  ],
  exports: [ACCOUNT_TURNS, GpxReader],
})
export class FileReadingModule {}
