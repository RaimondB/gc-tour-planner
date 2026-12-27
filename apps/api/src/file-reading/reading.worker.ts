// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//
// piscina worker entry of the reading pool (ADR-0014): everything that opens,
// unzips or parses a file. GpxReader starts it. Imports only packages, so that
// tests can run this file as it is, without a build.

import { createHash } from "node:crypto";
import { Activities } from "@gctp/shared";
import {
  classifyGpxText,
  GPX_SNIFF_BYTES,
  type GpxFileKind,
  hasTooManyPoints,
  IMPORT_TEXTS,
  listZipGpxMembers,
  type ParsedGpx,
  parseGpx,
  readZipMember,
  type ZipListing,
} from "@gctp/shared/gpx";
import { move, transferableSymbol, valueSymbol } from "piscina";

export type ReadingTask =
  | { kind: "gpx"; gpx: Uint8Array; known: string[] }
  | { kind: "open-zip"; zip: Uint8Array }
  | {
      kind: "zip-member";
      zip: Uint8Array;
      path: string;
      known: string[];
      postponeWaypoints: boolean;
    }
  | { kind: "track"; gpx: Uint8Array };

export interface Unreadable {
  status: "unreadable";
  /** For the user. */
  message: string;
  /** For the operator, about a damaged file: never a part of the file. */
  detail?: string;
}

/** A file whose SHA-256 is among the `known` ones: not parsed. */
export interface KnownFile {
  status: "known";
  sha256: string;
}

export interface ReadFile {
  status: "read";
  sha256: string;
  parsed: ParsedGpx;
  /** The file itself, handed over to whoever asked. */
  gpx: Uint8Array;
}

export type GpxReading = ReadFile | KnownFile | Unreadable;

export type ZipMemberReading =
  | (GpxReading & { kind: GpxFileKind })
  /** Not a GPX file with caches or waypoints. */
  | { status: "rejected"; message: string }
  /** A waypoint file, to be read after the cache files. */
  | { status: "postponed" };

export type OpenedZip =
  /** `zip` is in shared memory: it can go to the worker again and again. */
  { status: "open"; zip: Uint8Array; listing: ZipListing } | Unreadable;

export type TrackReading =
  | { status: "read"; track: Activities.ParsedTrack }
  | Unreadable;

export type ReadingResult =
  | GpxReading
  | ZipMemberReading
  | OpenedZip
  | TrackReading;

const messageOf = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

const textOf = (bytes: Uint8Array): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
    "utf8",
  );

function readGpx(gpx: Uint8Array, known: readonly string[]): GpxReading {
  const sha256 = createHash("sha256").update(gpx).digest("hex");
  if (known.includes(sha256)) return { status: "known", sha256 };
  const text = textOf(gpx);
  if (hasTooManyPoints(text))
    return { status: "unreadable", message: IMPORT_TEXTS.tooManyPoints };
  try {
    return { status: "read", sha256, parsed: parseGpx(text), gpx };
  } catch (err) {
    return {
      status: "unreadable",
      message: IMPORT_TEXTS.damaged,
      detail: messageOf(err),
    };
  }
}

function openZip(bytes: Uint8Array): OpenedZip {
  try {
    const listing = listZipGpxMembers(bytes);
    const zip = new Uint8Array(new SharedArrayBuffer(bytes.byteLength));
    zip.set(bytes);
    return { status: "open", zip, listing };
  } catch (err) {
    return { status: "unreadable", message: messageOf(err) };
  }
}

function readMember(
  task: Extract<ReadingTask, { kind: "zip-member" }>,
): ZipMemberReading {
  let gpx: Uint8Array;
  try {
    gpx = withoutBom(readZipMember(task.zip, task.path));
  } catch (err) {
    return { status: "rejected", message: messageOf(err) };
  }
  const { kind, reason } = classifyGpxText(
    textOf(gpx.subarray(0, GPX_SNIFF_BYTES)),
  );
  if (kind === "rejected") return { status: "rejected", message: reason ?? "" };
  if (kind === "waypoints" && task.postponeWaypoints)
    return { status: "postponed" };
  return { ...readGpx(gpx, task.known), kind };
}

/** The stored hashes of zip members are over the text without its BOM. */
function withoutBom(bytes: Uint8Array): Uint8Array {
  const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return hasBom ? bytes.subarray(3) : bytes;
}

function readTrack(gpx: Uint8Array): TrackReading {
  try {
    return { status: "read", track: Activities.parseGpxTrack(textOf(gpx)) };
  } catch (err) {
    if (err instanceof Activities.TrackParseError)
      return { status: "unreadable", message: err.message };
    throw err;
  }
}

function read(task: ReadingTask): ReadingResult {
  switch (task.kind) {
    case "gpx":
      return readGpx(task.gpx, task.known);
    case "open-zip":
      return openZip(task.zip);
    case "zip-member":
      return readMember(task);
    case "track":
      return readTrack(task.gpx);
  }
}

/** What GpxReader receives is always a {@link ReadingResult}. */
export default function readingTask(task: ReadingTask): unknown {
  const result = read(task);
  if (!("gpx" in result)) return result;
  // Hand the file back without copying it.
  return move({
    [transferableSymbol]: result.gpx.buffer,
    [valueSymbol]: result,
  });
}
