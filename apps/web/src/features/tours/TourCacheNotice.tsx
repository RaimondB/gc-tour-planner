// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type JSX } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import {
  tourAllFound,
  tourDone,
  tourNeedsUpdate,
  type SavedTourDetail,
} from "@gctp/shared/tours";
import { deleteTour } from "../../lib/api.js";
import { deadCachesLabel, disabledCachesLabel } from "./unavailable-caches.js";

/**
 * On an opened saved tour (ADR-0056): which of its caches are archived, gone
 * from the user's data, or temporarily disabled. A tour still to walk with
 * archived or gone caches offers *Replan without them* (the replan leaves them
 * out; *Save changes* then overwrites the tour) or *Delete tour*. A walked tour
 * is kept as walked, so it only says what changed since.
 */
export function TourCacheNotice({
  tour,
  online,
  canReplan,
  replanPending,
  notPlanned,
  onReplan,
  onDeleted,
}: {
  tour: Pick<
    SavedTourDetail,
    "id" | "name" | "walkCount" | "unavailableCaches"
  >;
  online: boolean;
  canReplan: boolean;
  replanPending: boolean;
  /** The message that the replan asked for here failed, if it did. */
  notPlanned: JSX.Element | null;
  onReplan: () => void;
  onDeleted: () => void;
}): JSX.Element | null {
  const qc = useQueryClient();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dead = deadCachesLabel(tour.unavailableCaches);
  const disabled = disabledCachesLabel(tour.unavailableCaches);
  if (!dead && !disabled) return null;
  const update = tourNeedsUpdate(tour);

  const remove = async () => {
    if (!window.confirm(`Delete "${tour.name}"? This can't be undone.`)) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteTour(tour.id);
      void qc.invalidateQueries({ queryKey: ["tours"] });
      void qc.invalidateQueries({ queryKey: ["tour-footprints"] });
      onDeleted();
    } catch (err) {
      setError((err as Error).message);
      setDeleting(false);
    }
  };

  return (
    <div
      className={`tour-cache-notice${update ? " tour-cache-notice--warn" : ""}`}
      role="status"
    >
      {dead && update && (
        <p>
          <TriangleAlert size={14} aria-hidden="true" />{" "}
          <strong>{dead}.</strong> Replan the tour without them, or delete it if
          you no longer want it.
        </p>
      )}
      {dead && !update && (
        <p>
          <strong>{dead}</strong> since you walked this tour. They stay in the
          tour as you walked it.
        </p>
      )}
      {disabled && (
        <p>
          {disabled} — the owner may bring{" "}
          {disabled.startsWith("1 ") ? "it" : "them"} back.
        </p>
      )}
      {update && notPlanned}
      {update && (
        <div className="tour-cache-notice__actions">
          <button
            type="button"
            className="primary"
            onClick={onReplan}
            disabled={!online || !canReplan || replanPending || deleting}
            title={
              canReplan
                ? "Plan the loop again without them; then Save changes"
                : "Too few caches left to plan a loop"
            }
          >
            {replanPending ? "Replanning…" : "Replan without them"}
          </button>
          <button
            type="button"
            onClick={() => void remove()}
            disabled={!online || deleting}
          >
            {deleting ? "Deleting…" : "Delete tour"}
          </button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * On an opened saved tour not walked yet: how many of its caches are still to
 * find, under the user's found-source choice (ADR-0057). A walk may not have
 * been recorded, or caches were found on another day.
 */
export function TourFindStatus({
  tour,
}: {
  tour: Pick<
    SavedTourDetail,
    "walkCount" | "cacheCount" | "foundCount" | "stillToFind"
  >;
}): JSX.Element | null {
  if (tourAllFound(tour))
    return (
      <p className="tour-find-status tour-find-status--done">
        All caches of this tour are found.
      </p>
    );
  if (tourDone(tour)) return null;
  return (
    <p className="tour-find-status">
      <strong>
        {tour.stillToFind} of {tour.cacheCount}
      </strong>{" "}
      caches still to find
      {tour.foundCount > 0 ? ` · ${tour.foundCount} already found` : ""}.
    </p>
  );
}
