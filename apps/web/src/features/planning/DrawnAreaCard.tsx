// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import { Lasso } from "lucide-react";
import type { AreaCandidate } from "./drawn-area.js";

/**
 * Pick a cluster: the drawn area as a candidate (ADR-0048). Offers to draw one,
 * explains how while drawing, and once drawn shows what it holds, with Plan /
 * Edit by hand / Redraw / Clear.
 */
export function DrawnAreaCard({
  drawing,
  candidate,
  loading,
  max,
  planning,
  planDisabledReason,
  notPlanned,
  onStartDrawing,
  onCancelDrawing,
  onPlan,
  onEditByHand,
  onClear,
}: {
  drawing: boolean;
  /** Null when no area is drawn. */
  candidate: AreaCandidate | null;
  loading: boolean;
  /** Most caches a tour holds. */
  max: number;
  planning: boolean;
  /** Why Plan is unavailable (offline, start point missing), if it is. */
  planDisabledReason: string | null;
  /** The message that planning this area failed, if it did. */
  notPlanned: JSX.Element | null;
  onStartDrawing: () => void;
  onCancelDrawing: () => void;
  onPlan: () => void;
  onEditByHand: () => void;
  onClear: () => void;
}): JSX.Element {
  if (drawing) {
    return (
      <div className="drawn-area drawn-area--drawing" role="status">
        <span>
          Draw around the caches you want — let go to finish. Esc cancels.
        </span>
        <button type="button" className="secondary" onClick={onCancelDrawing}>
          Cancel
        </button>
      </div>
    );
  }
  if (!candidate) {
    return (
      <button
        type="button"
        className="secondary drawn-area__start"
        onClick={onStartDrawing}
      >
        <Lasso size={16} aria-hidden="true" /> Draw an area
      </button>
    );
  }
  const available = candidate.inside - candidate.leftOutSaved;
  const n = Math.min(available, max);
  return (
    <section className="drawn-area" aria-label="Your area">
      <div className="drawn-area__head">
        <strong>Your area</strong> ·{" "}
        {loading ? "…" : `${n} ${n === 1 ? "cache" : "caches"}`}
      </div>
      {available > max && (
        <p className="drawn-area__note">
          {available} caches inside — planning the {max} nearest its centre.
          Draw a smaller area to choose.
        </p>
      )}
      {candidate.leftOutSaved > 0 && (
        <p className="drawn-area__note">
          {candidate.leftOutSaved}{" "}
          {candidate.leftOutSaved === 1 ? "cache" : "caches"} in saved tours
          left out.
        </p>
      )}
      <p className="drawn-area__note drawn-area__note--muted">
        The tour is trimmed to your distance and time; raise them and Replan to
        fit more of the area in.
      </p>
      {notPlanned}
      <div className="drawn-area__actions">
        <button
          type="button"
          className="primary"
          onClick={onPlan}
          disabled={n < 2 || planning || planDisabledReason !== null}
          title={
            planDisabledReason ??
            (n < 2 ? "The area needs at least 2 caches" : undefined)
          }
        >
          {planning ? "Planning…" : "Plan your area"}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={onEditByHand}
          disabled={n === 0}
          title="Copy the area's caches into an editable selection — shift-click the map to add/remove"
        >
          Edit by hand
        </button>
        <button type="button" className="secondary" onClick={onStartDrawing}>
          Redraw
        </button>
        <button type="button" className="secondary" onClick={onClear}>
          Clear
        </button>
      </div>
    </section>
  );
}
