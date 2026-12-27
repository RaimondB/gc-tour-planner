// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useRef, useState, type JSX } from "react";
import { AdvancedSection } from "../shell/AdvancedSection.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { expandBatch } from "../../lib/gpx-batch.js";
import { ImportResults } from "./ImportResults.js";
import { PocketQueriesLink } from "./pocket-queries-link.js";
import { isStandaloneApp } from "./pq-return.js";
import { useSkipShareReview } from "./share-review-pref.js";
import { useImportBatch, type ImportBatch } from "./use-import-batch.js";

/**
 * GPX upload (FR-I1) as an import batch (FR-I21): any mix of `.gpx`/`.xml`
 * and `.zip` (a Pocket Query zip holds the caches + `-wpts` waypoints files).
 */
export function UploadDropzone({
  batch: outerBatch,
}: {
  /**
   * The import batch, when it must outlive this component (the "Your caches"
   * panel may close mid-upload). Defaults to its own.
   */
  batch?: ImportBatch;
} = {}): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);
  const online = useOnline();
  const [dragging, setDragging] = useState(false);
  const [solvedCoordinates, setSolvedCoordinates] = useState(false);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const ownBatch = useImportBatch();
  const batch = outerBatch ?? ownBatch;
  const busy = reading || batch.running;
  const [skipShareReview, setSkipShareReview] = useSkipShareReview();

  const accept = async (list: FileList | null | undefined) => {
    const files = Array.from(list ?? []);
    if (files.length === 0 || busy) return;
    setReadError(null);
    setReading(true);
    try {
      const expanded = await expandBatch(
        files.map((f) => ({ name: f.name, blob: f })),
      );
      setReading(false);
      await batch.run(expanded, { solvedCoordinates });
    } catch (e) {
      setReading(false);
      setReadError(
        `Couldn't read the files: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div className="upload">
      <AdvancedSection title="Upload options">
        <label className="checkbox" style={{ marginBottom: 8 }}>
          <input
            type="checkbox"
            checked={solvedCoordinates}
            onChange={(e) => setSolvedCoordinates(e.target.checked)}
          />
          These files contain my solved coordinates
        </label>
        {solvedCoordinates && (
          <small className="muted" style={{ display: "block" }}>
            Every cache in the files is marked solved and its planning location
            set to the file&rsquo;s coordinates (Mystery solution or Multi
            final). The original posted coordinate is kept, and a normal Pocket
            Query re-upload won&rsquo;t overwrite the solved location.
          </small>
        )}
        <label className="checkbox" style={{ marginTop: 8 }}>
          <input
            type="checkbox"
            checked={!skipShareReview}
            onChange={(e) => setSkipShareReview(!e.target.checked)}
          />
          Review shared files before importing
        </label>
      </AdvancedSection>
      <div
        className={`dropzone${dragging ? " dropzone--active" : ""}${
          online ? "" : " dropzone--disabled"
        }`}
        onDragEnter={(e) => {
          e.preventDefault();
          if (online) setDragging(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (online) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (online) void accept(e.dataTransfer.files);
        }}
        onClick={() => online && !busy && inputRef.current?.click()}
        role="button"
        tabIndex={online ? 0 : -1}
        aria-disabled={!online || busy}
        onKeyDown={(e) => {
          if (online && !busy && (e.key === "Enter" || e.key === " "))
            inputRef.current?.click();
        }}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".gpx,.zip,application/gpx+xml,application/xml,text/xml,application/zip,application/x-zip-compressed"
          hidden
          disabled={!online}
          onChange={(e) => void accept(e.target.files)}
        />
        <div className="dropzone__primary">
          {!online
            ? "GPX upload needs a connection"
            : reading
              ? "Reading files…"
              : batch.running
                ? "Uploading…"
                : "Choose GPX or Pocket Query zip files, or drop them here"}
        </div>
        {!busy && batch.items.length === 0 && (
          <div className="dropzone__hint">
            Pocket Query zip, single GPX or &ldquo;My Finds&rdquo; — a
            My&nbsp;Finds export is detected automatically and its caches marked
            as found.
          </div>
        )}
        {readError && <div className="dropzone__error">{readError}</div>}
      </div>
      <ImportResults
        items={batch.items}
        hourFull={batch.hourFull}
        onForce={(i) => void batch.force(i)}
        disabled={busy || !online}
      />
      <div className="dropzone__hint upload__pq-link">
        <PocketQueriesLink /> —{" "}
        {isStandaloneApp()
          ? "download it, then tap ✕ (top left) to come back and import it."
          : "download it, then come back to this tab to import it."}
      </div>
    </div>
  );
}
