// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { currentAccount } from "./account-storage.js";
import type { NamedBlob } from "./gpx-batch.js";

/**
 * Files shared to GCTP from the Android share sheet (FR-I21 / ADR-0042).
 * `public/share-target-sw.js` stages them in this cache as
 * `/_shared/<batchId>/<index>/<encoded name>`; this module reads them back.
 * Keep the cache name and key layout in sync with that script.
 */
export const SHARED_CACHE = "shared-files";
const SHARED_AT_HEADER = "X-Gctp-Shared-At";
/** Id of the account that was signed in at the share; empty for nobody. */
const ACCOUNT_HEADER = "X-Gctp-Account";
/** Set when an account took over files shared while nobody was signed in. */
const SIGNED_OUT_HEADER = "X-Gctp-Shared-Signed-Out";
/** Abandoned shares are dropped after this long. */
export const SHARED_BATCH_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** One shared while nobody was signed in waits this long for a sign-in. */
export const UNCLAIMED_BATCH_MAX_AGE_MS = 60 * 60 * 1000;

/** `?share=` values the SW uses when nothing was staged. */
export type ShareProblem = "failed" | "empty";

export interface SharedBatch {
  id: string;
  sharedAt: number;
  /** Shared while nobody was signed in: whoever takes it over reviews it. */
  sharedSignedOut: boolean;
  files: NamedBlob[];
}

const KEY = /^\/_shared\/([^/]+)\/(\d+)\/(.+)$/;

function available(): boolean {
  return typeof caches !== "undefined";
}

/** Every staged batch with its account (null: not recorded), oldest first, files as shared. */
async function readBatches(): Promise<
  (SharedBatch & { account: string | null })[]
> {
  if (!available()) return [];
  const cache = await caches.open(SHARED_CACHE);
  const byId = new Map<
    string,
    {
      sharedAt: number;
      account: string | null;
      sharedSignedOut: boolean;
      files: { i: number; f: NamedBlob }[];
    }
  >();
  for (const req of await cache.keys()) {
    const m = KEY.exec(new URL(req.url).pathname);
    if (!m) continue;
    const [, id, index, encName] = m;
    const res = await cache.match(req);
    if (!res) continue;
    const entry = byId.get(id!) ?? {
      sharedAt: Number(res.headers.get(SHARED_AT_HEADER)) || 0,
      account: res.headers.get(ACCOUNT_HEADER),
      sharedSignedOut:
        res.headers.get(ACCOUNT_HEADER) === "" ||
        res.headers.has(SIGNED_OUT_HEADER),
      files: [],
    };
    entry.files.push({
      i: Number(index),
      f: { name: decodeURIComponent(encName!), blob: await res.blob() },
    });
    byId.set(id!, entry);
  }
  return [...byId.entries()]
    .map(([id, { files, ...batch }]) => ({
      id,
      ...batch,
      files: files.sort((a, b) => a.i - b.i).map(({ f }) => f),
    }))
    .sort((a, b) => a.sharedAt - b.sharedAt);
}

/** Fired on `window` after files were staged from inside the app. */
export const SHARED_STAGED_EVENT = "gctp:shared-staged";

async function stage(
  id: string,
  files: readonly NamedBlob[],
  sharedAt: number,
  account: string,
  sharedSignedOut = false,
): Promise<void> {
  const cache = await caches.open(SHARED_CACHE);
  await Promise.all(
    files.map((f, i) =>
      cache.put(
        `/_shared/${id}/${i}/${encodeURIComponent(f.name)}`,
        new Response(f.blob, {
          headers: {
            "Content-Type": f.blob.type || "application/octet-stream",
            [SHARED_AT_HEADER]: String(sharedAt),
            [ACCOUNT_HEADER]: account,
            ...(sharedSignedOut ? { [SIGNED_OUT_HEADER]: "1" } : {}),
          },
        }),
      ),
    ),
  );
}

/**
 * Stage files picked inside the app (the "back from geocaching.com" card) the
 * same way the SW stages a share, so both reach the same review dialog.
 * Returns false when Cache Storage isn't available.
 */
export async function stageSharedFiles(
  files: readonly File[],
  now = Date.now(),
): Promise<boolean> {
  if (!available() || files.length === 0) return false;
  const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const named = files.map((f, i) => ({ name: f.name || `file-${i}`, blob: f }));
  await stage(id, named, now, currentAccount() ?? "");
  window.dispatchEvent(new Event(SHARED_STAGED_EVENT));
  return true;
}

export async function deleteSharedBatch(id: string): Promise<void> {
  if (!available()) return;
  const cache = await caches.open(SHARED_CACHE);
  const prefix = `/_shared/${id}/`;
  for (const req of await cache.keys())
    if (new URL(req.url).pathname.startsWith(prefix)) await cache.delete(req);
}

/** All batches of one account. */
export async function deleteSharedBatchesOf(account: string): Promise<void> {
  for (const b of await readBatches())
    if (b.account === account) await deleteSharedBatch(b.id);
}

/** Batches from a version that didn't record the account: they go to `owner`. */
export async function labelSharedBatches(owner: string | null): Promise<void> {
  for (const b of await readBatches()) {
    if (b.account !== null) continue;
    if (owner === null) await deleteSharedBatch(b.id);
    else await stage(b.id, b.files, b.sharedAt, owner);
  }
}

/**
 * Drop batches that waited too long, and return the signed-in account's own.
 * It also takes the ones shared while nobody was signed in, if they are recent:
 * sharing first and signing in then is one action.
 */
export async function sweepSharedBatches(
  now = Date.now(),
): Promise<SharedBatch[]> {
  const me = currentAccount();
  const mine: SharedBatch[] = [];
  for (const { account, ...batch } of await readBatches()) {
    const maxAge =
      account === "" ? UNCLAIMED_BATCH_MAX_AGE_MS : SHARED_BATCH_MAX_AGE_MS;
    if (now - batch.sharedAt > maxAge) await deleteSharedBatch(batch.id);
    else if (me !== null && (account === me || account === "")) {
      if (account === "")
        await stage(batch.id, batch.files, batch.sharedAt, me, true);
      mine.push(batch);
    }
  }
  return mine;
}
