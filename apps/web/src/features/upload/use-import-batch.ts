// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { GpxZipMemberResult } from "@gctp/shared/gpx";
import {
  ApiError,
  uploadGpx,
  uploadGpxZip,
  type UploadGpxResult,
} from "../../lib/api.js";
import { orderBatch, type BatchFile } from "../../lib/gpx-batch.js";

export type ImportItemStatus =
  | "pending"
  | "uploading"
  | "done"
  | "error"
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

export interface ImportBatch {
  items: readonly ImportItem[];
  running: boolean;
  /** Upload every non-rejected file, cache files first (FR-I21). */
  run: (files: readonly BatchFile[], opts: ImportOptions) => Promise<void>;
  /** FR-I12 — re-process one already-uploaded file. */
  force: (index: number) => Promise<void>;
  reset: () => void;
}

function errorText(e: unknown): string {
  if (e instanceof ApiError)
    return `Upload failed (${e.status}): ${e.body.slice(0, 120)}`;
  return `Upload failed: ${e instanceof Error ? e.message : String(e)}`;
}

/**
 * Sequential upload of an import batch through `POST /gpx/upload`, one result
 * per file. A failing file doesn't stop the rest. Every `/caches` view is
 * invalidated once at the end if anything was written.
 */
export function useImportBatch(): ImportBatch {
  const queryClient = useQueryClient();
  const [items, setItems] = useState<ImportItem[]>([]);
  const [running, setRunning] = useState(false);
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

  const uploadOne = async (
    file: BatchFile,
    i: number,
    force: boolean,
  ): Promise<boolean> => {
    patch(i, { status: "uploading", error: null });
    try {
      const result = await uploadGpx(
        new File([file.blob], file.name, { type: "application/gpx+xml" }),
        { force, solvedCoordinates: optsRef.current.solvedCoordinates },
      );
      patch(i, { status: "done", result });
      return !result.duplicate;
    } catch (e) {
      patch(i, { status: "error", error: errorText(e) });
      return false;
    }
  };

  /** One request for all of a zip's importable members (FR-I21). */
  const uploadZip = async (
    unit: Extract<Unit, { zip: Blob }>,
    ordered: readonly BatchFile[],
  ): Promise<boolean> => {
    for (const i of unit.indices)
      patch(i, { status: "uploading", error: null });
    let files: GpxZipMemberResult[];
    try {
      ({ files } = await uploadGpxZip(unit.zip, unit.zipName, {
        solvedCoordinates: optsRef.current.solvedCoordinates,
      }));
    } catch (e) {
      for (const i of unit.indices)
        patch(i, { status: "error", error: errorText(e) });
      return false;
    }
    let wrote = false;
    const unmatched = [...files];
    for (const i of unit.indices) {
      const at = unmatched.findIndex((f) => f.name === ordered[i]!.name);
      const member = at === -1 ? null : unmatched.splice(at, 1)[0]!;
      if (member?.status === "done" && member.result) {
        patch(i, { status: "done", result: member.result });
        if (!member.result.duplicate) wrote = true;
      } else {
        patch(i, {
          status: "error",
          error: member?.message ?? "The server didn't process this file",
        });
      }
    }
    return wrote;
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
      setRunning(true);
      let wrote = false;
      for (const unit of uploadUnits(ordered)) {
        if (!mounted.current) return;
        const changed =
          "zip" in unit
            ? await uploadZip(unit, ordered)
            : await uploadOne(ordered[unit.index]!, unit.index, false);
        if (changed) wrote = true;
      }
      if (wrote) {
        void queryClient.invalidateQueries({ queryKey: ["caches"] });
        void queryClient.invalidateQueries({ queryKey: ["latest-import"] });
      }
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
      if (await uploadOne(item.file, index, true)) {
        void queryClient.invalidateQueries({ queryKey: ["caches"] });
        void queryClient.invalidateQueries({ queryKey: ["latest-import"] });
      }
      if (mounted.current) setRunning(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, running, queryClient],
  );

  const reset = useCallback(() => setItems([]), []);

  return { items, running, run, force, reset };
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
