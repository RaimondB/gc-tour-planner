// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { NestExpressApplication } from "@nestjs/platform-express";
import { json, raw } from "express";

/**
 * Create the app with these. Nest's own body parsers would also read forms;
 * the API takes JSON (ADR-0021 §3), so `useBodyParsers` adds what it needs.
 */
export const APP_OPTIONS = { bodyParser: false } as const;

/** Every request body parser of the app. File uploads have their own. */
export function useBodyParsers(app: NestExpressApplication): void {
  // Buffer raw image/webp bodies (the saved-tour map snapshot, PUT
  // /tours/:id/preview). The filter means this parser only touches image/webp
  // requests. The 1 MB limit is a backstop; the controller enforces the real
  // 512 KB cap.
  app.use(raw({ type: "image/webp", limit: "1mb" }));
  // A walk handed over by the Garmin sync service (ADR-0052) carries every
  // recorded fix (~45 bytes each, up to MAX_PUSHED_FIXES): past the 100 KB
  // default. Only this internal route gets the larger limit.
  app.use("/internal/garmin/walks", json({ limit: "4mb" }));
  // Every other route, after the one above: a body parsed once is skipped.
  app.use(json());
}
