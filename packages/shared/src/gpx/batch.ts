// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { unzipSync } from "fflate";

/**
 * FR-I21 / ADR-0042 — Pocket Query zips and import batches. Shared by the
 * browser (review + per-file rows) and the API (`POST /gpx/upload-zip`), so
 * both apply the same limits, classification and order. Pure: bytes and
 * strings in, no Blob/Buffer/IO.
 */

/*
 * The limits on imports. This is the only place that sets them; the docs
 * explain them in FR-I25.
 */

/**
 * Per GPX file, and per upload request. The web server in front of the API has
 * the same limit of its own (`client_max_body_size` in infra/nginx.conf).
 */
export const GPX_MAX_FILE_BYTES = 64 * 1024 * 1024;
export const GPX_MAX_ZIP_MEMBERS = 20;
/** Uncompressed total per zip (and per browser batch). */
export const GPX_MAX_BATCH_BYTES = 128 * 1024 * 1024;
/** How much of a file is sniffed to classify it. */
export const GPX_SNIFF_BYTES = 64 * 1024;
/** Caches and waypoints in one file, together. */
export const GPX_MAX_POINTS = 20_000;
/** Warnings listed per file; one more line gives the total. */
export const GPX_MAX_WARNINGS = 100;
/** A longer name is cut here. */
export const GPX_MAX_NAME_LENGTH = 200;
/** A longer hint or waypoint note is cut here. */
export const GPX_MAX_TEXT_LENGTH = 5_000;
/** A cache or waypoint with a longer code is skipped, with a warning. */
export const GPX_MAX_CODE_LENGTH = 100;
/** Caches per account, all files together. */
export const MAX_CACHES_PER_ACCOUNT = 100_000;
/** Files per account in {@link IMPORT_WINDOW_MS}, from the first file on. */
export const IMPORT_FILES_PER_HOUR = 100;
export const IMPORT_WINDOW_MS = 60 * 60 * 1000;
/** Original files kept per account, compressed; the oldest go first. */
export const MAX_ORIGINALS_BYTES = 500 * 1024 * 1024;

const written = (n: number): string => n.toLocaleString("en-US");

/** What a user sees when a file or a request is refused. */
export const IMPORT_TEXTS = {
  tooManyPoints: `Too big: a file can hold up to ${written(GPX_MAX_POINTS)} caches and waypoints. Split it into smaller files.`,
  tooSlow: "This file takes too long to read. Split it into smaller files.",
  accountFull: `Not imported: an account can hold up to ${written(MAX_CACHES_PER_ACCOUNT)} caches, and this file would go over that.`,
  /** After an Adventure Lab update that couldn't add every stage. */
  accountFullForLabs: `Some new stages weren't added: your account is full (${written(MAX_CACHES_PER_ACCOUNT)} caches).`,
  /** No limit: a file with caches or waypoints that `parseGpx` can't read. */
  damaged: "This file is damaged or incomplete. Download it again.",
  /** The web app adds when to go on, from the answer's `Retry-After`. */
  hourFull: `You can import ${IMPORT_FILES_PER_HOUR} files an hour.`,
  tooManyWaiting:
    "Too many imports at once. Wait until one is ready, then try again.",
};

/**
 * The `code` of a 429 answer to an upload. `import_hour_full` comes with
 * `Retry-After` in seconds.
 */
export const IMPORT_REFUSALS = {
  hourFull: "import_hour_full",
  tooManyWaiting: "too_many_imports",
} as const;

/**
 * More caches and waypoints than one file may hold? Counts the `<wpt` tags, so
 * a file that is too big is refused without parsing it.
 */
export function hasTooManyPoints(gpx: string): boolean {
  let count = 0;
  for (let i = gpx.indexOf("<wpt"); i !== -1; i = gpx.indexOf("<wpt", i + 4))
    if (++count > GPX_MAX_POINTS) return true;
  return false;
}

export type GpxFileKind = "caches" | "waypoints" | "rejected";

export interface GpxClassification {
  kind: GpxFileKind;
  /** Lab2Gpx Adventure Lab export (a cache file). */
  adventureLab: boolean;
  /** `<groundspeak:cache` occurrences — a rough count for the UI. */
  cacheCount: number;
  /** Why the file won't be imported (kind `rejected`). */
  reason: string | null;
}

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

export function isZipBytes(head: Uint8Array): boolean {
  return head.length >= 4 && ZIP_MAGIC.every((b, i) => head[i] === b);
}

/**
 * Classify a GPX by its opening bytes; count caches over the whole text.
 * UX only — the parser stays the authority on what a file contains.
 */
export function classifyGpxText(text: string): GpxClassification {
  const head = text.slice(0, GPX_SNIFF_BYTES);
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

export interface ZipGpxMember {
  /** Path inside the zip (unique); pass to `readZipMember`. */
  path: string;
  /** Base name, shown to the user and used as the upload filename. */
  name: string;
  /** Declared uncompressed size. */
  size: number;
}

export interface ZipListing {
  members: ZipGpxMember[];
  /** Members skipped by a limit, never inflated. */
  rejected: { name: string; reason: string }[];
}

export class ZipReadError extends Error {}

const isGpxMember = (path: string): boolean =>
  /\.gpx$/i.test(path) && !path.endsWith("/") && !/(^|\/)__MACOSX\//.test(path);

const baseName = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1);

/**
 * List a zip's `*.gpx` members without inflating anything (the fflate filter
 * sees the central directory and declines every entry). Limits: at most
 * `GPX_MAX_ZIP_MEMBERS` members, each ≤ `GPX_MAX_FILE_BYTES`, together
 * ≤ `budgetBytes`, all on the declared sizes. Throws `ZipReadError` for a
 * corrupt archive.
 */
export function listZipGpxMembers(
  zip: Uint8Array,
  budgetBytes = GPX_MAX_BATCH_BYTES,
): ZipListing {
  const members: ZipGpxMember[] = [];
  const rejected: ZipListing["rejected"] = [];
  let total = 0;
  try {
    unzipSync(zip, {
      filter: (f) => {
        if (!isGpxMember(f.name)) return false;
        const name = baseName(f.name);
        if (members.length >= GPX_MAX_ZIP_MEMBERS) {
          rejected.push({ name, reason: "Too many files in this zip" });
        } else if (
          f.originalSize > GPX_MAX_FILE_BYTES ||
          total + f.originalSize > budgetBytes
        ) {
          rejected.push({ name, reason: "Too large to import" });
        } else {
          total += f.originalSize;
          members.push({ path: f.name, name, size: f.originalSize });
        }
        return false;
      },
    });
  } catch (e) {
    throw new ZipReadError(
      `Couldn't open this zip: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  members.sort((a, b) => a.path.localeCompare(b.path));
  return { members, rejected };
}

/**
 * Inflate one listed member. Its output can't exceed the declared size (fflate
 * allocates exactly that), and is re-checked against the cap anyway.
 */
export function readZipMember(zip: Uint8Array, path: string): Uint8Array {
  let out: Uint8Array | undefined;
  try {
    out = unzipSync(zip, { filter: (f) => f.name === path })[path];
  } catch (e) {
    throw new ZipReadError(
      `Couldn't read ${baseName(path)}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (!out) throw new ZipReadError(`${baseName(path)} is missing from the zip`);
  if (out.byteLength > GPX_MAX_FILE_BYTES)
    throw new ZipReadError(`${baseName(path)} is too large to import`);
  return out;
}

const KIND_ORDER: Record<GpxFileKind, number> = {
  caches: 0,
  waypoints: 1,
  rejected: 2,
};

/**
 * Cache files before waypoint files: the server attaches a waypoint to a
 * parent cache the user already owns, so a PQ's `-wpts.gpx` must land after
 * its caches. The `-wpts` filename is only a tie-breaker. Stable.
 */
export function orderGpxFiles<T extends { kind: GpxFileKind; name: string }>(
  files: readonly T[],
): T[] {
  const wpts = (f: T): number => (/-wpts\.gpx$/i.test(f.name) ? 1 : 0);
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

/**
 * The user's latest cache import (FR-I22): shown in the "Your caches" panel.
 * Adventure Lab syncs are not imports here. `GET /gpx/latest-import` → this or
 * `null` when the user has none.
 */
export interface LatestImport {
  filename: string;
  uploadedAt: string;
  /** When Groundspeak generated the Pocket Query (`<gpx><time>`), if known. */
  exportedAt: string | null;
  cacheCount: number;
}
