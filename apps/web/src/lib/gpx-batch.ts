// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { unzipSync } from "fflate";

/**
 * FR-I21 / ADR-0041 — turn whatever the user dropped or shared (any mix of
 * `.gpx`, `.xml` and `.zip`) into an ordered list of GPX files to upload one
 * by one. Classification only drives the UI and the upload order; the server
 * parser stays the authority on what a file contains.
 */

/** The server's per-file upload cap (`MAX_GPX_BYTES` in gpx.controller.ts). */
export const MAX_GPX_BYTES = 64 * 1024 * 1024;
export const MAX_ZIP_MEMBERS = 20;
export const MAX_BATCH_BYTES = 128 * 1024 * 1024;
/** How much of a file is sniffed to classify it. */
const SNIFF_BYTES = 64 * 1024;

export type GpxFileKind = "caches" | "waypoints" | "rejected";

export interface BatchFile {
  name: string;
  blob: Blob;
  /** The zip this file came out of, if any. */
  fromZip: string | null;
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

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

async function isZip(blob: Blob): Promise<boolean> {
  if (blob.size < 4) return false;
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  return ZIP_MAGIC.every((b, i) => head[i] === b);
}

function rejected(
  name: string,
  blob: Blob,
  fromZip: string | null,
  reason: string,
): BatchFile {
  return {
    name,
    blob,
    fromZip,
    kind: "rejected",
    adventureLab: false,
    cacheCount: 0,
    reason,
  };
}

/** Classify a GPX by its opening bytes; count caches over the whole text. */
export function classifyGpxText(text: string): {
  kind: GpxFileKind;
  adventureLab: boolean;
  cacheCount: number;
  reason: string | null;
} {
  const head = text.slice(0, SNIFF_BYTES);
  if (!/<gpx[\s>]/.test(head))
    return {
      kind: "rejected",
      adventureLab: false,
      cacheCount: 0,
      reason: "Not a GPX file",
    };
  if (/<groundspeak:cache[\s>]/.test(head))
    return {
      kind: "caches",
      adventureLab: /lab2gpx/i.test(head),
      cacheCount: countOccurrences(text, "<groundspeak:cache"),
      reason: null,
    };
  if (/<wpt[\s>]/.test(head))
    return {
      kind: "waypoints",
      adventureLab: false,
      cacheCount: 0,
      reason: null,
    };
  return {
    kind: "rejected",
    adventureLab: false,
    cacheCount: 0,
    reason: "No geocaches or waypoints in this file",
  };
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + 1))
    count++;
  return count;
}

async function classifyBlob(
  name: string,
  blob: Blob,
  fromZip: string | null,
): Promise<BatchFile> {
  if (blob.size > MAX_GPX_BYTES)
    return rejected(name, blob, fromZip, "Larger than 64 MB");
  const c = classifyGpxText(await blob.text());
  return { name, blob, fromZip, ...c };
}

const isGpxMember = (path: string): boolean =>
  /\.gpx$/i.test(path) && !path.endsWith("/") && !/(^|\/)__MACOSX\//.test(path);

const baseName = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1);

/**
 * Expand a dropped/shared selection into classified GPX files. A zip is
 * recognised by its magic bytes (shared files can arrive with odd names); its
 * `*.gpx` members are kept, everything else in it is ignored. Limits guard
 * against zip bombs: member count, per-member and per-batch uncompressed size,
 * checked on the declared size and again on the real output.
 */
export async function expandBatch(
  inputs: readonly NamedBlob[],
): Promise<BatchFile[]> {
  const out: BatchFile[] = [];
  let total = 0;
  for (const { name, blob } of inputs) {
    if (!(await isZip(blob))) {
      total += blob.size;
      out.push(
        total > MAX_BATCH_BYTES
          ? rejected(name, blob, null, "Batch larger than 128 MB")
          : await classifyBlob(name, blob, null),
      );
      continue;
    }
    let members: Record<string, Uint8Array>;
    const tooBig: string[] = [];
    let kept = 0;
    try {
      members = unzipSync(new Uint8Array(await blob.arrayBuffer()), {
        filter: (f) => {
          if (!isGpxMember(f.name)) return false;
          if (kept >= MAX_ZIP_MEMBERS) return false;
          if (
            f.originalSize > MAX_GPX_BYTES ||
            total + f.originalSize > MAX_BATCH_BYTES
          ) {
            tooBig.push(f.name);
            return false;
          }
          kept++;
          total += f.originalSize;
          return true;
        },
      });
    } catch {
      out.push(rejected(name, blob, null, "Couldn't open this zip"));
      continue;
    }
    for (const path of tooBig)
      out.push(
        rejected(baseName(path), new Blob(), name, "Too large to import"),
      );
    const paths = Object.keys(members).sort();
    if (paths.length === 0 && tooBig.length === 0) {
      out.push(rejected(name, blob, null, "No GPX files in this zip"));
      continue;
    }
    for (const path of paths) {
      const bytes = members[path]!;
      // The declared size can lie; the real output is what counts.
      if (bytes.byteLength > MAX_GPX_BYTES) {
        out.push(
          rejected(baseName(path), new Blob(), name, "Too large to import"),
        );
        continue;
      }
      const member = new Blob([bytes as BlobPart], {
        type: "application/gpx+xml",
      });
      out.push(await classifyBlob(baseName(path), member, name));
    }
  }
  return out;
}

const KIND_ORDER: Record<GpxFileKind, number> = {
  caches: 0,
  waypoints: 1,
  rejected: 2,
};

/**
 * Cache files before waypoint files: the server attaches a waypoint to a
 * parent cache the user already owns, so a fresh PQ's `-wpts.gpx` must land
 * after its caches. The `-wpts` filename is only a tie-breaker. Stable.
 */
export function orderBatch(files: readonly BatchFile[]): BatchFile[] {
  const wpts = (f: BatchFile): number => (/-wpts\.gpx$/i.test(f.name) ? 1 : 0);
  return files
    .map((f, i) => ({ f, i }))
    .sort(
      (a, b) =>
        KIND_ORDER[a.f.kind] - KIND_ORDER[b.f.kind] ||
        wpts(a.f) - wpts(b.f) ||
        a.i - b.i,
    )
    .map(({ f }) => f);
}
