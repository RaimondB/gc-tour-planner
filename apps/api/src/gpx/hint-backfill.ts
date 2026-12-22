// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { parseGpx } from "@gctp/shared/gpx";
import type { GpxStorageService } from "./gpx-storage.service.js";
import type { GpxRepository } from "./gpx.repository.js";

export interface HintBackfillResult {
  uploads: number;
  unreadable: number;
  cachesUpdated: number;
}

/**
 * Fill `caches.hint` from the stored uploads (FR-I9) for caches imported
 * before hints were kept (migration 1790600000000). Oldest file first, so
 * the newest file's hint wins, as on import; a file without the hint
 * element leaves a hint alone. Only the hint changes — unlike
 * `POST /admin/uploads/:id/reprocess`, which re-runs the whole import
 * (data dates, finds, the probably-archived judgement).
 */
export async function backfillHints(
  repo: Pick<GpxRepository, "listStoredUploads" | "setHints">,
  storage: Pick<GpxStorageService, "read">,
  log: (line: string) => void = () => undefined,
): Promise<HintBackfillResult> {
  const result: HintBackfillResult = {
    uploads: 0,
    unreadable: 0,
    cachesUpdated: 0,
  };
  // owner → code → the latest file's hint; written once at the end, so a
  // re-run changes nothing.
  const latest = new Map<string, Map<string, string | null>>();
  for (const upload of await repo.listStoredUploads()) {
    result.uploads += 1;
    let caches;
    try {
      caches = parseGpx(await storage.read(upload.id)).caches;
    } catch (err) {
      result.unreadable += 1;
      log(`upload ${upload.id}: unreadable (${(err as Error).message})`);
      continue;
    }
    let byCode = latest.get(upload.ownerId);
    if (!byCode) latest.set(upload.ownerId, (byCode = new Map()));
    for (const c of caches) {
      if (c.hint !== undefined) byCode.set(c.sourceId, c.hint);
    }
  }
  for (const [ownerId, byCode] of latest) {
    result.cachesUpdated += await repo.setHints(
      ownerId,
      [...byCode].map(([code, hint]) => ({ code, hint })),
    );
  }
  return result;
}
