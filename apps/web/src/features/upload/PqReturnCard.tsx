// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useRef, useState, type JSX } from "react";
import { stageSharedFiles } from "../../lib/shared-files.js";
import { usePqReturn } from "./pq-return.js";

/**
 * FR-I21 — shown when the user comes back from geocaching.com's Pocket
 * Queries page. "Choose file" opens the system picker (Android starts it in
 * Recent/Downloads, so the zip just downloaded is on top); the picked files go
 * through the same review dialog as a share.
 */
export function PqReturnCard(): JSX.Element | null {
  const { show, dismiss } = usePqReturn();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  if (!show) return null;

  const onFiles = async (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    setError(null);
    try {
      if (await stageSharedFiles(files)) dismiss();
      else
        setError("Couldn't open the file here — use the upload box instead.");
    } catch {
      setError("Couldn't open the file here — use the upload box instead.");
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div
      className="pwa-update-toast pq-return-card"
      role="status"
      aria-live="polite"
    >
      <span>
        Back from geocaching.com? Import the Pocket Query you just downloaded.
        {error && <span className="pq-return-card__error">{error}</span>}
      </span>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        accept=".gpx,.zip,application/gpx+xml,application/zip,application/x-zip-compressed"
        onChange={(e) => void onFiles(e.target.files)}
        data-testid="pq-return-input"
      />
      <span className="pwa-update-toast__actions">
        <button
          type="button"
          className="pwa-update-toast__reload"
          onClick={() => inputRef.current?.click()}
        >
          Choose file
        </button>
        <button
          type="button"
          className="pwa-update-toast__dismiss"
          onClick={dismiss}
        >
          Not now
        </button>
      </span>
    </div>
  );
}
