// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, type JSX } from "react";
import { IMPORT_TEXTS, OUTDATED_AFTER_HOURS } from "@gctp/shared/gpx";
import type { UploadGpxResult } from "../../lib/api.js";
import { hhmm } from "../../lib/clock-time.js";
import type { BatchFile } from "../../lib/gpx-batch.js";
import type { HourFull, ImportItem } from "./use-import-batch.js";

export function kindLabel(file: BatchFile): string {
  if (file.kind === "caches")
    return file.adventureLab ? "Adventure Lab" : "Caches";
  if (file.kind === "waypoints") return "Waypoints";
  return "Not imported";
}

/** One row per file of an import batch (FR-I21), below a full hour's message. */
export function ImportResults({
  items,
  hourFull,
  onForce,
  disabled,
}: {
  items: readonly ImportItem[];
  hourFull: HourFull | null;
  onForce: (index: number) => void;
  disabled: boolean;
}): JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <>
      <HourFullMessage hourFull={hourFull} />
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
    </>
  );
}

/**
 * FR-I25: when the user can go on. The region is there before the message, so
 * that screen readers announce it, and each refusal adds a new paragraph, so
 * that they announce the same message again.
 */
function HourFullMessage({
  hourFull,
}: {
  hourFull: HourFull | null;
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  // "Upload anyway" may be far down the list.
  useEffect(() => {
    if (hourFull) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [hourFull]);
  return (
    <div ref={ref} className="import-hour-full" role="status">
      {hourFull && (
        <p key={hourFull.refusedAt.getTime()}>
          {IMPORT_TEXTS.hourFull} Go on after {hhmm(hourFull.goOnAt)} with the
          same files: the ones already imported are skipped.
        </p>
      )}
    </div>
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
      // With a result, this is "upload anyway": its button stays, and with it
      // the keyboard focus.
      return item.result ? (
        <DuplicateNotice uploading onForce={onForce} disabled />
      ) : (
        <div className="muted">Uploading…</div>
      );
    case "rejected":
      return (
        <div className="dropzone__error">
          {item.file.reason ?? "Not a geocaching file"} — not imported.
        </div>
      );
    case "error":
      return <div className="dropzone__error">{item.error}</div>;
    case "notYet":
      return <div className="muted">Not imported yet</div>;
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
 *
 * `aria-disabled`, because a button with `disabled` loses the keyboard focus.
 */
function DuplicateNotice({
  uploading = false,
  onForce,
  disabled,
}: {
  uploading?: boolean;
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
          onClick={disabled ? undefined : onForce}
          aria-disabled={disabled}
        >
          {uploading ? "Uploading…" : "Upload anyway"}
        </button>
      </div>
    </div>
  );
}

/**
 * "What just happened" summary rendered after a successful upload.
 * Breaks down the FR-I11 stats into something a user can read at a
 * glance: total + per-type + new/updated/already newer + disabled/archived.
 */
function UploadSummary({ result }: { result: UploadGpxResult }): JSX.Element {
  const { stats, waypointsInserted, findsRecorded, warnings, myFinds } = result;
  // FR-I11: skips are mostly overlap between Pocket Queries (a cache also in
  // a file generated later); only an old file (`outdated`) is worth a warning.
  const outdated = stats.outdated ?? 0;
  const alreadyNewer = stats.stale - outdated;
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
      {alreadyNewer > 0 && (
        <>
          ,{" "}
          <span title="These caches are also in a Pocket Query generated later — in this import or an earlier one — so that newer copy was kept. Nothing is out of date.">
            {alreadyNewer} already newer
          </span>
        </>
      )}
      {outdated > 0 && (
        <>
          ,{" "}
          <span
            title={`This file was generated more than ${OUTDATED_AFTER_HOURS} hours before the data you already have for these caches, so your newer data was kept. Download a fresh Pocket Query to update them.`}
            style={{ color: "#ff6f00" }}
          >
            {outdated} kept from newer data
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
