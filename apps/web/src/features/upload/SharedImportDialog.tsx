// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useRef, useState, type JSX } from "react";
import { useNavigate } from "@tanstack/react-router";
import { expandBatch, type BatchFile } from "../../lib/gpx-batch.js";
import {
  SHARED_STAGED_EVENT,
  deleteSharedBatch,
  sweepSharedBatches,
  type SharedBatch,
} from "../../lib/shared-files.js";
import { useTimeReached } from "../../lib/use-time-reached.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { ImportResults, kindLabel } from "./ImportResults.js";
import { useSkipShareReview } from "./share-review-pref.js";
import { useImportBatch } from "./use-import-batch.js";

type State =
  | { kind: "idle" }
  | { kind: "problem"; message: string }
  | { kind: "review"; batch: SharedBatch; files: BatchFile[]; auto: boolean }
  | { kind: "results"; batch: SharedBatch };

const PROBLEMS: Record<string, string> = {
  failed:
    "The shared files didn't reach GCTP. Open the app once (so it can finish installing), then share again.",
  empty: "Nothing was shared — no files arrived.",
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * FR-I21 / ADR-0042 — review + import of files shared to GCTP from the
 * Android share sheet, or picked on the "back from geocaching.com" card. The
 * SW stages shares in Cache Storage and redirects to `/?share=<id>`; we also
 * pick up batches staged before a reload, so the URL param is only a hint.
 */
export function SharedImportDialog(): JSX.Element | null {
  const navigate = useNavigate();
  const online = useOnline();
  const [skipReview, setSkipReview] = useSkipShareReview();
  const [solvedCoordinates, setSolvedCoordinates] = useState(false);
  const [state, setState] = useState<State>({ kind: "idle" });
  const batch = useImportBatch();
  const { run, reset } = batch;
  const dialogRef = useRef<HTMLDivElement>(null);
  // Read when a batch is loaded, so ticking "skip" on the review screen
  // applies to the next share instead of importing this one on the spot.
  const skipReviewRef = useRef(skipReview);
  skipReviewRef.current = skipReview;

  const loadNext = useCallback(async () => {
    const [next] = await sweepSharedBatches();
    if (!next) {
      setState({ kind: "idle" });
      return;
    }
    reset();
    setSolvedCoordinates(false);
    setState({
      kind: "review",
      batch: next,
      files: await expandBatch(next.files),
      auto: skipReviewRef.current,
    });
  }, [reset]);

  // Once on mount: surface a share problem from the SW/nginx, strip `?share=`
  // from the URL, then look for staged batches.
  useEffect(() => {
    const share = new URLSearchParams(window.location.search).get("share");
    if (share !== null) void navigate({ to: "/", search: {}, replace: true });
    if (share && PROBLEMS[share]) {
      setState({ kind: "problem", message: PROBLEMS[share] });
      return;
    }
    void loadNext().catch(() =>
      setState({
        kind: "problem",
        message: "Couldn't read the shared files.",
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Files picked in the app (PqReturnCard) are staged like a share. If the
  // dialog is busy, `close()` picks them up next.
  const idleRef = useRef(true);
  idleRef.current = state.kind === "idle";
  useEffect(() => {
    const onStaged = () => {
      if (idleRef.current) void loadNext();
    };
    window.addEventListener(SHARED_STAGED_EVENT, onStaged);
    return () => window.removeEventListener(SHARED_STAGED_EVENT, onStaged);
  }, [loadNext]);

  const startImport = useCallback(async () => {
    if (state.kind !== "review") return;
    const { batch: shared, files } = state;
    setState({ kind: "results", batch: shared });
    await run(files, { solvedCoordinates });
  }, [state, run, solvedCoordinates]);

  // "Skip this review": import as soon as we're online.
  useEffect(() => {
    if (state.kind === "review" && state.auto && online) void startImport();
  }, [state, online, startImport]);

  const canGoOn = useTimeReached(batch.hourFull?.goOnAt ?? null);
  const unfinished = batch.items.some(
    (i) => i.status === "error" || i.status === "notYet",
  );
  const importable =
    state.kind === "review" && state.files.some((f) => f.kind !== "rejected");

  const close = useCallback(async () => {
    if (state.kind === "review" || state.kind === "results")
      await deleteSharedBatch(state.batch.id);
    reset();
    await loadNext();
  }, [state, reset, loadNext]);

  useEffect(() => {
    if (state.kind === "idle") return;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !batch.running) void close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.kind, batch.running, close]);

  if (state.kind === "idle") return null;

  return (
    <div className="about-backdrop" role="presentation">
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="about-dialog share-import"
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-import-title"
      >
        <header className="about-dialog__header">
          <h2 id="share-import-title">Import shared files</h2>
          {!batch.running && (
            <button
              type="button"
              onClick={() => void close()}
              aria-label="Close"
            >
              ✕
            </button>
          )}
        </header>

        {state.kind === "problem" && (
          <>
            <p>{state.message}</p>
            <div className="share-import__actions">
              <button
                type="button"
                className="primary"
                onClick={() => void close()}
              >
                OK
              </button>
            </div>
          </>
        )}

        {state.kind === "review" && (
          <>
            <ul className="import-results">
              {state.files.map((f, i) => (
                <li key={`${f.fromZip ?? ""}/${f.name}/${i}`}>
                  <div className="import-results__head">
                    <strong>{f.name}</strong>
                    <span className="chip">{kindLabel(f)}</span>
                    {f.fromZip && (
                      <span className="muted">from {f.fromZip}</span>
                    )}
                  </div>
                  <div
                    className={
                      f.kind === "rejected" ? "dropzone__error" : "muted"
                    }
                  >
                    {f.kind === "rejected"
                      ? `${f.reason ?? "Not a geocaching file"} — won't be imported.`
                      : `${formatSize(f.blob.size)}${
                          f.kind === "caches"
                            ? ` · ~${f.cacheCount} cache${f.cacheCount === 1 ? "" : "s"}`
                            : ""
                        }`}
                  </div>
                </li>
              ))}
            </ul>
            {importable && (
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={solvedCoordinates}
                  onChange={(e) => setSolvedCoordinates(e.target.checked)}
                />
                These files contain my solved coordinates
              </label>
            )}
            <label className="checkbox">
              <input
                type="checkbox"
                checked={skipReview}
                onChange={(e) => setSkipReview(e.target.checked)}
              />
              Skip this review next time
            </label>
            {!online && importable && (
              <p className="muted">
                No connection — the files stay here until you&rsquo;re back
                online.
              </p>
            )}
            <div className="share-import__actions">
              <button type="button" onClick={() => void close()}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={!importable || !online}
                onClick={() => void startImport()}
              >
                Import
              </button>
            </div>
          </>
        )}

        {state.kind === "results" && (
          <>
            <ImportResults
              items={batch.items}
              hourFull={batch.hourFull}
              onForce={(i) => void batch.force(i)}
              disabled={batch.running || !online}
            />
            {!batch.running && (
              <div className="share-import__actions">
                {unfinished && canGoOn && (
                  <button
                    type="button"
                    disabled={!online}
                    onClick={() =>
                      void batch.run(
                        batch.items.map((i) => i.file),
                        { solvedCoordinates },
                      )
                    }
                  >
                    Try again
                  </button>
                )}
                <button
                  type="button"
                  className="primary"
                  onClick={() => void close()}
                >
                  Done
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
