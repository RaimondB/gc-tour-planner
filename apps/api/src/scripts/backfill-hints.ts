// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// One-off operator task: fill caches.hint from the stored uploads.
//   docker compose exec api node dist/scripts/backfill-hints.js
// Reads DATABASE_URL and UPLOADS_DIR like the API. Safe to re-run.

import { createDb } from "@gctp/db";
import { GpxStorageService } from "../gpx/gpx-storage.service.js";
import { GpxRepository } from "../gpx/gpx.repository.js";
import { backfillHints } from "../gpx/hint-backfill.js";

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const db = createDb({ url });
  try {
    const result = await backfillHints(
      new GpxRepository(db),
      new GpxStorageService(process.env.UPLOADS_DIR ?? ""),
      (line) => process.stdout.write(`${line}\n`),
    );
    process.stdout.write(
      `hint backfill: ${result.uploads} uploads, ${result.unreadable} unreadable, ${result.cachesUpdated} caches updated\n`,
    );
  } finally {
    await db.destroy();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
