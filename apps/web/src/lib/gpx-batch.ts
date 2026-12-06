// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  classifyGpxText,
  GPX_MAX_BATCH_BYTES,
  GPX_MAX_FILE_BYTES,
  GPX_MAX_ZIP_MEMBERS,
  isZipBytes,
  listZipGpxMembers,
  orderGpxFiles,
  readZipMember,
  type GpxFileKind,
} from "@gctp/shared/gpx";

/**
 * FR-I21 / ADR-0042 — turn whatever the user dropped or shared (any mix of
 * `.gpx`, `.xml` and `.zip`) into classified GPX files for the review screen
 * and the per-file result rows. Zips are opened here only to show what's in
 * them; the original zip is what gets uploaded (`POST /gpx/upload-zip`), so
 * the compressed bytes travel. Limits, classification and order come from
 * `@gctp/shared/gpx`, the same code the API uses.
 */

export { classifyGpxText, type GpxFileKind } from "@gctp/shared/gpx";
export const MAX_GPX_BYTES = GPX_MAX_FILE_BYTES;
export const MAX_ZIP_MEMBERS = GPX_MAX_ZIP_MEMBERS;
export const MAX_BATCH_BYTES = GPX_MAX_BATCH_BYTES;

export interface BatchFile {
  name: string;
  blob: Blob;
  /** The zip this file came out of, if any. */
  fromZip: string | null;
  /** That zip's original bytes, uploaded as-is. */
  zip: Blob | null;
  kind: GpxFileKind;
  /** Lab2Gpx Adventure Lab export (a cache file). */
  adventureLab: boolean;
  /** `<groundspeak:cache` occurrences — a rough count for the review screen. */
  cacheCount: number;
  /** Why the file won't be uploaded (kind `rejected`). */
  reason: string | null;
}

export interface NamedBlob {
  name: string;
  blob: Blob;
}

function rejected(
  name: string,
  blob: Blob,
  zip: { name: string; blob: Blob } | null,
  reason: string,
): BatchFile {
  return {
    name,
    blob,
    fromZip: zip?.name ?? null,
    zip: zip?.blob ?? null,
    kind: "rejected",
    adventureLab: false,
    cacheCount: 0,
    reason,
  };
}

async function classifyBlob(
  name: string,
  blob: Blob,
  zip: { name: string; blob: Blob } | null,
): Promise<BatchFile> {
  if (blob.size > MAX_GPX_BYTES)
    return rejected(name, blob, zip, "Larger than 64 MB");
  const c = classifyGpxText(await blob.text());
  return {
    name,
    blob,
    fromZip: zip?.name ?? null,
    zip: zip?.blob ?? null,
    ...c,
  };
}

/**
 * Expand a dropped/shared selection into classified GPX files. A zip is
 * recognised by its magic bytes (shared files can arrive with odd names); its
 * `*.gpx` members are kept, everything else in it is ignored. Zip-bomb limits
 * apply to the declared sizes before anything is inflated.
 */
export async function expandBatch(
  inputs: readonly NamedBlob[],
): Promise<BatchFile[]> {
  const out: BatchFile[] = [];
  let total = 0;
  for (const { name, blob } of inputs) {
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (!isZipBytes(head)) {
      total += blob.size;
      out.push(
        total > MAX_BATCH_BYTES
          ? rejected(name, blob, null, "Batch larger than 128 MB")
          : await classifyBlob(name, blob, null),
      );
      continue;
    }
    const zip = { name, blob };
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let listing: ReturnType<typeof listZipGpxMembers>;
    try {
      listing = listZipGpxMembers(bytes, Math.max(0, MAX_BATCH_BYTES - total));
    } catch {
      out.push(rejected(name, blob, null, "Couldn't open this zip"));
      continue;
    }
    for (const r of listing.rejected)
      out.push(rejected(r.name, new Blob(), zip, r.reason));
    if (listing.members.length === 0 && listing.rejected.length === 0) {
      out.push(rejected(name, blob, null, "No GPX files in this zip"));
      continue;
    }
    for (const m of listing.members) {
      total += m.size;
      let member: Uint8Array;
      try {
        member = readZipMember(bytes, m.path);
      } catch (e) {
        out.push(
          rejected(
            m.name,
            new Blob(),
            zip,
            e instanceof Error ? e.message : String(e),
          ),
        );
        continue;
      }
      out.push(
        await classifyBlob(
          m.name,
          new Blob([member as BlobPart], { type: "application/gpx+xml" }),
          zip,
        ),
      );
    }
  }
  return out;
}

/** Cache files before waypoint files, rejected last (see `orderGpxFiles`). */
export function orderBatch(files: readonly BatchFile[]): BatchFile[] {
  return orderGpxFiles(files);
}
