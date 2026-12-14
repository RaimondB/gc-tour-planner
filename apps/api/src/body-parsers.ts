// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { NestExpressApplication } from "@nestjs/platform-express";
import { json, raw } from "express";

/** Request body parsers beyond Nest's defaults. */
export function useBodyParsers(app: NestExpressApplication): void {
  // Buffer raw image/webp bodies (the saved-tour map snapshot, PUT
  // /tours/:id/preview). The filter means this parser only touches image/webp
  // requests — every JSON route is untouched and still parsed by Nest. The 1 MB
  // limit is a backstop; the controller enforces the real 512 KB cap.
  app.use(raw({ type: "image/webp", limit: "1mb" }));
  // A walk handed over by the Garmin sync service (ADR-0052) carries every
  // recorded fix (~45 bytes each, up to MAX_PUSHED_FIXES): past the 100 KB
  // default. Only this internal route gets the larger limit.
  app.use("/internal/garmin/walks", json({ limit: "4mb" }));
  // Nest adds its own JSON parser only when the app has no `jsonParser` layer
  // yet — and the path-scoped one above counts. So add the global one here,
  // after it (a body parsed once is skipped), with Nest's defaults.
  app.use(json());
}
