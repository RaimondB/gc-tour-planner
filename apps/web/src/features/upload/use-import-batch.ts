// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  IMPORT_REFUSALS,
  IMPORT_WINDOW_MS,
  type GpxZipMemberResult,
} from "@gctp/shared/gpx";
import {
  ApiError,
  errorDetails,
  refusalText,
  uploadGpx,
  uploadGpxZip,
  type UploadGpxResult,
} from "../../lib/api.js";
import { orderBatch, type BatchFile } from "../../lib/gpx-batch.js";
import { cachesChanged } from "../../lib/refresh.js";

export type ImportItemStatus =
  | "pending"
  | "uploading"
  | "done"
  | "error"
  /** Not sent, or sent back, because the hour is full (FR-I25). */
  | "notYet"
  | "rejected";

export interface ImportItem {
  file: BatchFile;
  status: ImportItemStatus;
  result: UploadGpxResult | null;
  error: string | null;
}

export interface ImportOptions {
  solvedCoordinates: boolean;
}

/** The account imported its files for this hour (FR-I25). */
export interface HourFull {
  /** When the server said so: tells one refusal from the next. */
  refusedAt: Date;
  /** From when the user can import again, on a whole minute. */
  goOnAt: Date;
}

export interface ImportBatch {
  items: readonly ImportItem[];
  running: boolean;
  /** Set when the latest upload was refused because the hour is full. */
  hourFull: HourFull | null;
  /** Upload every non-rejected file, cache files first (FR-I21). */
  run: (files: readonly BatchFile[], opts: ImportOptions) => Promise<void>;
  /** FR-I12 — re-process one already-uploaded file. */
  force: (index: number) => Promise<void>;
  reset: () => void;
}

function errorText(e: unknown): string {
  if (e instanceof ApiError)
    return (
      refusalText(e) ?? `Upload failed (${e.status}): ${e.body.slice(0, 120)}`
    );
  return `Upload failed: ${e instanceof Error ? e.message : String(e)}`;
}

const MINUTE_MS = 60_000;

/**
 * When to go on after a full hour: the server's `Retry-After`, up to the next
 * whole minute, because the message shows no seconds.
 */
export function goOnTime(
  retryAfterS: number | undefined,
  refusedAt: Date,
): Date {
  const waitMs =
    retryAfterS === undefined ? IMPORT_WINDOW_MS : retryAfterS * 1000;
  return new Date(
    Math.ceil((refusedAt.getTime() + waitMs) / MINUTE_MS) * MINUTE_MS,
  );
}

function hourFullFrom(e: unknown): HourFull | null {
  if (
    !(e instanceof ApiError) ||
    errorDetails(e).code !== IMPORT_REFUSALS.hourFull
  )
    return null;
  const refusedAt = new Date();
  return { refusedAt, goOnAt: goOnTime(e.retryAfterS, refusedAt) };
}

/** What became of one request. After `hourFull` no other one is of use. */
type Sent = "changed" | "unchanged" | "hourFull";

/**
 * Sequential upload of an import batch through `POST /gpx/upload`, one result
 * per file. A failing file doesn't stop the rest; a full hour (FR-I25) does.
 * Everything that shows caches is refreshed once at the end if anything was
 * written.
 */
export function useImportBatch(): ImportBatch {
  const queryClient = useQueryClient();
  const [items, setItems] = useState<ImportItem[]>([]);
  const [running, setRunning] = useState(false);
  const [hourFull, setHourFull] = useState<HourFull | null>(null);
  const optsRef = useRef<ImportOptions>({ solvedCoordinates: false });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const patch = (i: number, next: Partial<ImportItem>) => {
    if (!mounted.current) return;
    setItems((prev) =>
      prev.map((it, j) => (j === i ? { ...it, ...next } : it)),
    );
  };

  /** A failed request: the hour is full, or its files get the error. */
  const failed = (e: unknown, indices: readonly number[]): Sent => {
    const full = hourFullFrom(e);
    if (full) {
      setHourFull(full);
      return "hourFull";
    }
    for (const i of indices) patch(i, { status: "error", error: errorText(e) });
    return "unchanged";
  };

  const uploadOne = async (
    file: BatchFile,
    i: number,
    force: boolean,
  ): Promise<Sent> => {
    patch(i, { status: "uploading", error: null });
    try {
      const result = await uploadGpx(
        new File([file.blob], file.name, { type: "application/gpx+xml" }),
        { force, solvedCoordinates: optsRef.current.solvedCoordinates },
      );
      patch(i, { status: "done", result });
      return result.duplicate ? "unchanged" : "changed";
    } catch (e) {
      return failed(e, [i]);
    }
  };

  /** One request for all of a zip's importable members (FR-I21). */
  const uploadZip = async (
    unit: Extract<Unit, { zip: Blob }>,
    ordered: readonly BatchFile[],
  ): Promise<Sent> => {
    for (const i of unit.indices)
      patch(i, { status: "uploading", error: null });
    let files: GpxZipMemberResult[];
    try {
      ({ files } = await uploadGpxZip(unit.zip, unit.zipName, {
        solvedCoordinates: optsRef.current.solvedCoordinates,
      }));
    } catch (e) {
      return failed(e, unit.indices);
    }
    let sent: Sent = "unchanged";
    const unmatched = [...files];
    for (const i of unit.indices) {
      const at = unmatched.findIndex((f) => f.name === ordered[i]!.name);
      const member = at === -1 ? null : unmatched.splice(at, 1)[0]!;
      if (member?.status === "done" && member.result) {
        patch(i, { status: "done", result: member.result });
        if (!member.result.duplicate) sent = "changed";
      } else {
        patch(i, {
          status: "error",
          error: member?.message ?? "The server didn't process this file",
        });
      }
    }
    return sent;
  };

  const refresh = () => {
    void cachesChanged(queryClient);
    void queryClient.invalidateQueries({ queryKey: ["latest-import"] });
  };

  const run = useCallback(
    async (files: readonly BatchFile[], opts: ImportOptions) => {
      optsRef.current = opts;
      const ordered = orderBatch(files);
      setItems(
        ordered.map((file) => ({
          file,
          status: file.kind === "rejected" ? "rejected" : "pending",
          result: null,
          error: null,
        })),
      );
      setHourFull(null);
      setRunning(true);
      let wrote = false;
      for (const unit of uploadUnits(ordered)) {
        // The user left the page: send no more files, but show what was written.
        if (!mounted.current) break;
        const sent =
          "zip" in unit
            ? await uploadZip(unit, ordered)
            : await uploadOne(ordered[unit.index]!, unit.index, false);
        if (sent === "changed") wrote = true;
        if (sent === "hourFull") {
          // Every file without a result: the refused ones and the ones not sent.
          setItems((prev) =>
            prev.map((it) =>
              it.status === "pending" || it.status === "uploading"
                ? { ...it, status: "notYet" }
                : it,
            ),
          );
          break;
        }
      }
      if (wrote) refresh();
      if (mounted.current) setRunning(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient],
  );

  const force = useCallback(
    async (index: number) => {
      const item = items[index];
      if (!item || running) return;
      setRunning(true);
      const sent = await uploadOne(item.file, index, true);
      if (sent === "changed") {
        setHourFull(null);
        refresh();
      }
      // Nothing happened to the file: its row stays as it was.
      if (sent === "hourFull") patch(index, item);
      if (mounted.current) setRunning(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, running, queryClient],
  );

  const reset = useCallback(() => {
    setItems([]);
    setHourFull(null);
  }, []);

  return { items, running, hourFull, run, force, reset };
}

type Unit =
  | { zip: Blob; zipName: string; indices: number[] }
  | { index: number };

/**
 * What to send, in order. A zip goes up as itself (the server orders its
 * members); loose files go one by one. Units holding a cache file go first so
 * a waypoints file finds its parent caches — the server orders within a zip,
 * this orders across the batch. Stable otherwise.
 */
export function uploadUnits(ordered: readonly BatchFile[]): Unit[] {
  const units: { unit: Unit; caches: boolean; first: number }[] = [];
  const byZip = new Map<Blob, (typeof units)[number]>();
  ordered.forEach((file, index) => {
    if (file.kind === "rejected") return;
    const caches = file.kind === "caches";
    if (!file.zip) {
      units.push({ unit: { index }, caches, first: index });
      return;
    }
    const existing = byZip.get(file.zip);
    if (existing && "zip" in existing.unit) {
      existing.unit.indices.push(index);
      existing.caches ||= caches;
      existing.first = Math.min(existing.first, index);
      return;
    }
    const entry = {
      unit: {
        zip: file.zip,
        zipName: file.fromZip ?? "upload.zip",
        indices: [index],
      },
      caches,
      first: index,
    };
    byZip.set(file.zip, entry);
    units.push(entry);
  });
  return units
    .sort((a, b) => Number(b.caches) - Number(a.caches) || a.first - b.first)
    .map(({ unit }) => unit);
}
