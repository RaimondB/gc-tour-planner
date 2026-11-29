// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, uploadGpx, type UploadGpxResult } from "../../lib/api.js";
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
      for (const [i, file] of ordered.entries()) {
        if (!mounted.current) return;
        if (file.kind === "rejected") continue;
        if (await uploadOne(file, i, false)) wrote = true;
      }
      if (wrote) void queryClient.invalidateQueries({ queryKey: ["caches"] });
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
      if (await uploadOne(item.file, index, true))
        void queryClient.invalidateQueries({ queryKey: ["caches"] });
      if (mounted.current) setRunning(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, running, queryClient],
  );

  const reset = useCallback(() => setItems([]), []);

  return { items, running, run, force, reset };
}
