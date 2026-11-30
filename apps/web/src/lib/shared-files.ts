// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { NamedBlob } from "./gpx-batch.js";

/**
 * Files shared to GCTP from the Android share sheet (FR-I21 / ADR-0042).
 * `public/share-target-sw.js` stages them in this cache as
 * `/_shared/<batchId>/<index>/<encoded name>`; this module reads them back.
 * Keep the cache name and key layout in sync with that script.
 */
export const SHARED_CACHE = "shared-files";
const SHARED_AT_HEADER = "X-Gctp-Shared-At";
/** Abandoned shares are dropped after this long. */
export const SHARED_BATCH_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** `?share=` values the SW uses when nothing was staged. */
export type ShareProblem = "failed" | "empty";

export interface SharedBatch {
  id: string;
  sharedAt: number;
  files: NamedBlob[];
}

const KEY = /^\/_shared\/([^/]+)\/(\d+)\/(.+)$/;

function available(): boolean {
  return typeof caches !== "undefined";
}

/** All staged batches, oldest first, files in their shared order. */
export async function listSharedBatches(): Promise<SharedBatch[]> {
  if (!available()) return [];
  const cache = await caches.open(SHARED_CACHE);
  const byId = new Map<
    string,
    { sharedAt: number; files: { i: number; f: NamedBlob }[] }
  >();
  for (const req of await cache.keys()) {
    const m = KEY.exec(new URL(req.url).pathname);
    if (!m) continue;
    const [, id, index, encName] = m;
    const res = await cache.match(req);
    if (!res) continue;
    const sharedAt = Number(res.headers.get(SHARED_AT_HEADER)) || 0;
    const entry = byId.get(id!) ?? { sharedAt, files: [] };
    entry.files.push({
      i: Number(index),
      f: { name: decodeURIComponent(encName!), blob: await res.blob() },
    });
    byId.set(id!, entry);
  }
  return [...byId.entries()]
    .map(([id, { sharedAt, files }]) => ({
      id,
      sharedAt,
      files: files.sort((a, b) => a.i - b.i).map(({ f }) => f),
    }))
    .sort((a, b) => a.sharedAt - b.sharedAt);
}

export async function deleteSharedBatch(id: string): Promise<void> {
  if (!available()) return;
  const cache = await caches.open(SHARED_CACHE);
  const prefix = `/_shared/${id}/`;
  for (const req of await cache.keys())
    if (new URL(req.url).pathname.startsWith(prefix)) await cache.delete(req);
}

/** Drop batches older than `maxAgeMs`; returns what's left. */
export async function sweepSharedBatches(
  now = Date.now(),
  maxAgeMs = SHARED_BATCH_MAX_AGE_MS,
): Promise<SharedBatch[]> {
  const batches = await listSharedBatches();
  const keep: SharedBatch[] = [];
  for (const b of batches) {
    if (now - b.sharedAt > maxAgeMs) await deleteSharedBatch(b.id);
    else keep.push(b);
  }
  return keep;
}
