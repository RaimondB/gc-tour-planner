// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import { Link } from "@tanstack/react-router";
import type {
  AdventureLabCoverage,
  AdventureLabSyncPhase,
} from "@gctp/shared/adventure-labs";
import { IMPORT_TEXTS } from "@gctp/shared/gpx";
import { ageDays } from "./freshness.js";
import type { AlSync, AreaCircle } from "./use-al-sync.js";

const PHASE_LABEL: Record<AdventureLabSyncPhase, string> = {
  queued: "Waiting to start…",
  fetching: "Fetching Adventure Labs…",
  importing: "Importing stages…",
  completion: "Updating your completion…",
  done: "Done",
  failed: "Failed",
};

/** How recently the area's Adventure Labs were updated, in words. */
export function coverageLine(
  c: AdventureLabCoverage | undefined,
  now: Date,
): string | null {
  if (!c || !c.enabled) return null;
  if (!c.lastSyncedAt) return "Not updated here yet.";
  const days = ageDays(c.lastSyncedAt, now);
  const when =
    days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  if (c.coveredFraction >= 0.99) return `Updated ${when}.`;
  if (c.coveredFraction > 0)
    return `Last updated ${when} — ${Math.round(c.coveredFraction * 100)} % of this area in the last ${c.windowDays} days.`;
  return `Last updated ${when} — not in the last ${c.windowDays} days.`;
}

/**
 * "Your caches" → Adventure Labs (FR-I19, FR-I22): update the labs of the
 * area being planned, with live progress, and how recent they are.
 */
export function AdventureLabsSection({
  area,
  areaLabel,
  coverage,
  sync,
  online,
  cachesStillOld = null,
}: {
  area: AreaCircle;
  /** "this search area", "this cluster", "your drawn area". */
  areaLabel: string;
  coverage: AdventureLabCoverage | undefined;
  sync: AlSync;
  online: boolean;
  /**
   * Set while the area's regular cache data is stale, so a finished lab update
   * doesn't read as "all up to date" (that needs a new Pocket Query).
   */
  cachesStillOld?: string | null;
}): JSX.Element {
  const s = sync.status;
  const line = coverageLine(coverage, new Date());
  const disabled = coverage !== undefined && !coverage.enabled;
  return (
    <section className="your-caches__section" aria-label="Adventure Labs">
      <h3>Adventure Labs</h3>
      {disabled ? (
        <p className="muted">Adventure Lab updates are off on this server.</p>
      ) : (
        <>
          {line && <p className="your-caches__status">{line}</p>}
          <button
            type="button"
            className="primary"
            onClick={() => sync.start(area)}
            disabled={sync.running || !online}
            title={online ? undefined : "Updating needs a connection."}
          >
            {sync.running
              ? "Updating…"
              : `Update Adventure Labs for ${areaLabel}`}
          </button>
          {sync.running && s && (
            <p className="muted" role="status">
              {PHASE_LABEL[s.phase]}
              {s.requestsTotal && s.requestsTotal > 1
                ? ` (part ${s.requestsDone ?? 1} of ${s.requestsTotal})`
                : ""}
            </p>
          )}
          {!sync.running && s?.phase === "done" && (
            <p className="muted" role="status">
              Updated — {s.importedCaches ?? 0} stage(s)
              {(s.crossedOff ?? 0) > 0
                ? `, ${s.crossedOff} completed crossed off`
                : ""}
              .
              {s.complete === false &&
                (s.incompleteReason === "account_full"
                  ? ` ${IMPORT_TEXTS.accountFullForLabs}`
                  : " The area was too big to update in one go — the outer part wasn't reached. Narrow the circle, or update again.")}
              {cachesStillOld && ` ${cachesStillOld}`}
            </p>
          )}
          {(s?.phase === "failed" || sync.startError) && (
            <p className="planner-error" role="alert">
              {sync.startError ?? s?.error ?? "The update failed."}
            </p>
          )}
          <small className="muted">
            Fetches the area&rsquo;s Adventure Labs from Lab2Gpx; big areas are
            fetched in parts. To cross off the ones you&rsquo;ve done, set your
            Geocaching GUID on the <Link to="/account">Account</Link> page.
          </small>
        </>
      )}
    </section>
  );
}
