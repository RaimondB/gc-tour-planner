// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import type { UploadGpxResult } from "../../lib/api.js";
import type { BatchFile } from "../../lib/gpx-batch.js";
import type { ImportItem } from "./use-import-batch.js";

export function kindLabel(file: BatchFile): string {
  if (file.kind === "caches")
    return file.adventureLab ? "Adventure Lab" : "Caches";
  if (file.kind === "waypoints") return "Waypoints";
  return "Not imported";
}

/** One row per file of an import batch (FR-I21). */
export function ImportResults({
  items,
  onForce,
  disabled,
}: {
  items: readonly ImportItem[];
  onForce: (index: number) => void;
  disabled: boolean;
}): JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <ul className="import-results">
      {items.map((item, i) => (
        <li key={`${item.file.fromZip ?? ""}/${item.file.name}/${i}`}>
          <div className="import-results__head">
            <strong>{item.file.name}</strong>
            <span className="chip">{kindLabel(item.file)}</span>
            {item.file.fromZip && (
              <span className="muted">from {item.file.fromZip}</span>
            )}
          </div>
          <ItemBody
            item={item}
            onForce={() => onForce(i)}
            disabled={disabled}
          />
        </li>
      ))}
    </ul>
  );
}

function ItemBody({
  item,
  onForce,
  disabled,
}: {
  item: ImportItem;
  onForce: () => void;
  disabled: boolean;
}): JSX.Element {
  switch (item.status) {
    case "pending":
      return <div className="muted">Waiting…</div>;
    case "uploading":
      return <div className="muted">Uploading…</div>;
    case "rejected":
      return (
        <div className="dropzone__error">
          {item.file.reason ?? "Not a geocaching file"} — not imported.
        </div>
      );
    case "error":
      return <div className="dropzone__error">{item.error}</div>;
    case "done":
      return item.result!.duplicate ? (
        <DuplicateNotice onForce={onForce} disabled={disabled} />
      ) : (
        <UploadSummary result={item.result!} />
      );
  }
}

/**
 * FR-I12 — shown when the server skipped a byte-identical re-upload. The
 * caches are already in place from the first upload; offer an explicit
 * "upload anyway" that re-processes the stored file (`force`).
 */
function DuplicateNotice({
  onForce,
  disabled,
}: {
  onForce: () => void;
  disabled: boolean;
}): JSX.Element {
  return (
    <div className="dropzone__success">
      <strong>Already uploaded.</strong> This exact file was uploaded before —
      nothing to do.
      <div style={{ marginTop: 6 }}>
        <button
          type="button"
          className="chip"
          onClick={onForce}
          disabled={disabled}
        >
          Upload anyway
        </button>
      </div>
    </div>
  );
}

/**
 * "What just happened" summary rendered after a successful upload.
 * Breaks down the FR-I11 stats into something a user can read at a
 * glance: total + per-type + new/updated/stale + disabled/archived.
 */
function UploadSummary({ result }: { result: UploadGpxResult }): JSX.Element {
  const { stats, waypointsInserted, findsRecorded, warnings, myFinds } = result;
  // Sort cache types by count desc so the dominant types lead.
  const typeRows = Object.entries(stats.byType).sort(([, a], [, b]) => b - a);
  if (stats.total === 0)
    return (
      <div className="dropzone__success">
        <strong>
          {waypointsInserted} waypoint{waypointsInserted === 1 ? "" : "s"}
        </strong>{" "}
        added to your caches.
        <Warnings warnings={warnings} />
      </div>
    );
  return (
    <div className="dropzone__success">
      {myFinds && (
        <div className="dropzone__myfinds">
          Detected a “My Finds” Pocket Query — {findsRecorded} cache
          {findsRecorded === 1 ? "" : "s"} marked as found.
        </div>
      )}
      <strong>{stats.total} caches</strong> ({stats.new} new, {stats.updated}{" "}
      updated
      {stats.stale > 0 && (
        <>
          ,{" "}
          <span
            title="Existing rows were newer than this PQ's export timestamp — skipped to avoid overwriting fresher data."
            style={{ color: "#ff6f00" }}
          >
            {stats.stale} stale-skipped
          </span>
        </>
      )}
      ){waypointsInserted > 0 && <>, {waypointsInserted} waypoints</>}
      {findsRecorded > 0 && <>, {findsRecorded} new finds</>}
      {(stats.disabled > 0 || stats.archived > 0) && (
        <div className="muted" style={{ marginTop: 4 }}>
          {stats.disabled > 0 && <>{stats.disabled} temporarily disabled</>}
          {stats.disabled > 0 && stats.archived > 0 && <> · </>}
          {stats.archived > 0 && <>{stats.archived} archived</>}
        </div>
      )}
      {(stats.probablyArchived.removed > 0 ||
        stats.probablyArchived.marked > 0) && (
        <div
          className="muted"
          style={{ marginTop: 4 }}
          title="Caches around this area that newer pocket queries no longer include — probably archived (ADR-0058)."
        >
          No longer in your pocket queries here:
          {stats.probablyArchived.removed > 0 && (
            <> {stats.probablyArchived.removed} removed</>
          )}
          {stats.probablyArchived.removed > 0 &&
            stats.probablyArchived.marked > 0 && <> ·</>}
          {stats.probablyArchived.marked > 0 && (
            <>
              {" "}
              {stats.probablyArchived.marked} kept hidden (in a tour, a walk or
              solved)
            </>
          )}
        </div>
      )}
      {typeRows.length > 0 && (
        <div style={{ marginTop: 4 }}>
          {typeRows.map(([type, count]) => (
            <span key={type} className="chip" style={{ marginRight: 4 }}>
              {type}: {count}
            </span>
          ))}
        </div>
      )}
      {stats.exportedAt && (
        <div className="muted" style={{ marginTop: 4, fontSize: "0.85em" }}>
          PQ generated {new Date(stats.exportedAt).toLocaleString()}
        </div>
      )}
      <Warnings warnings={warnings} />
    </div>
  );
}

function Warnings({ warnings }: { warnings: string[] }): JSX.Element | null {
  if (warnings.length === 0) return null;
  return (
    <details style={{ marginTop: 4 }}>
      <summary>{warnings.length} warning(s)</summary>
      <ul>
        {warnings.map((w, i) => (
          <li key={i}>{w}</li>
        ))}
      </ul>
    </details>
  );
}
