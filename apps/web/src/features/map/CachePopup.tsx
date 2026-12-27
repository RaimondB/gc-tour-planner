// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useId, useState, type JSX } from "react";
import { classifyMulti } from "@gctp/shared/caches";
import type { CacheType, FindSource } from "@gctp/shared/caches";
import type { FoundSource } from "@gctp/shared/auth";
import type { Tours } from "@gctp/shared";
import { MAX_LOOP_CACHES } from "@gctp/shared/tours";
import { AttributeChips } from "../caches/AttributeChips.js";
import type { SavedTourRef } from "../tours/saved-tour-footprints.js";
import type { CacheWalkVisit } from "../activities/use-tour-walks.js";
import { OUTCOME_LABEL } from "../activities/walk-format.js";

/** `unreachable` of a lab's stage, when the tour has no stage of that lab. */
const LAB_UNREACHABLE_COPY =
  "Skipped: not all stages of this Adventure Lab can be reached on foot.";

/**
 * Human copy for why a cache was left out of the current tour. `null` when the
 * cache is in the tour (no block rendered). The budget hint is only meaningful
 * for `budget`/`outlier` (`neededBudgetMeters`) and `time` (`neededMinutes`).
 */
export function dropReasonCopy(
  reason: Tours.DropReason,
  neededBudgetMeters?: number | null,
  neededMinutes?: number | null,
): string {
  const bump =
    neededBudgetMeters != null && neededBudgetMeters > 0
      ? ` (raising your budget by ~${Math.round(neededBudgetMeters)} m would fit it)`
      : "";
  switch (reason) {
    case "budget":
      return `Skipped to stay within your distance budget${bump}.`;
    case "time":
      return `Skipped to fit your time available${
        neededMinutes != null && neededMinutes > 0
          ? ` (~${Math.round(neededMinutes)} min more would fit it)`
          : ""
      }.`;
    case "outlier":
      return `Skipped — a long detour on foot (behind a barrier)${bump}.`;
    case "fringe":
      return "Skipped — an out-and-back spur the route already passes nearby.";
    case "unreachable":
      return "Skipped — couldn't be linked to the rest of the set on foot within your max-link distance (no route, or only a longer one).";
    case "adventure-incomplete":
      return "Skipped — part of an adventure that didn't fully fit (kept whole).";
    case "candidate-cap":
      return `Skipped: a tour holds up to ${MAX_LOOP_CACHES} caches.`;
    case "found":
      return "Left out — you've already found it.";
  }
}

export interface CachePopupProps {
  code: string;
  name: string;
  type: CacheType;
  difficulty: number | null;
  terrain: number | null;
  foundByMe: boolean;
  /** Mark it as found, or take that back. It is sent later when offline. */
  onToggleFound: () => void;
  /** The change waits: there is no connection, or sending it failed (FR-W8). */
  notSent?: boolean;
  /** The device couldn't store the change, so it wasn't made. */
  notSaved?: boolean;
  /** Curated cache attribute ids (positive only) for chip rendering. */
  attributeIds?: readonly number[];
  /** FR-SF8 multilingual description-hint keys (e.g. "fishingRod"). */
  descriptionHints?: readonly string[];
  /** FR-SF1 count of `stages` waypoints. 0 for non-multis. */
  stageCount?: number;
  /**
   * Adventure Lab deep-link GUID. When set (Adventure Lab stages), the popup
   * links to `labs.geocaching.com/goto/<id>` to open the Adventure in the Lab
   * app instead of the dead per-stage geocaching.com link.
   */
  adventureId?: string | null;
  /** Adventure Lab stage position (1-based) and total, for "Stage N of M". */
  stageSequence?: number | null;
  stageTotal?: number | null;
  /**
   * True for a *linear* Adventure Lab stage (stages must be done in order).
   * Adds a "Linear" hint so the user knows the tour routes them in sequence.
   */
  adventureSequential?: boolean | null;
  /**
   * Adventure-level completion rollup (FR-I19): how many of this adventure's
   * stages the user has found, and how many it has. Drives the "not started /
   * partly done / completed" line. Both 0 for non-AL caches.
   */
  adventureFoundCount?: number;
  adventureStageCount?: number;
  /**
   * True when the plotted location is a user-supplied solved/corrected
   * coordinate (Mystery solution or Multi final). Shows a pill + the
   * "remove solved coordinates" action.
   */
  solved?: boolean;
  /**
   * Remove the solved coordinate (revert to the posted coord). Provided only
   * when the cache is solved. Should resolve after the network call.
   */
  onClearSolved?: () => Promise<void>;
  /**
   * True while the per-cache detail (difficulty/terrain/attributes/hints) is
   * still loading from `GET /caches/:id` — the lean list doesn't carry them.
   * The header (code/name/type/found) renders immediately regardless.
   */
  loadingDetail?: boolean;
  /** The detail can't load now: no connection. */
  detailNeedsConnection?: boolean;
  /**
   * False when offline. Then a find that was already sent can't be unmarked: it
   * may be an official one. Removing solved coordinates and changing the route
   * need the server too. Defaults to true.
   */
  online?: boolean;
  /**
   * When this cache was dropped from the current tour, the reason — renders a
   * muted "Skipped from this tour" block. Null/undefined for caches that are in
   * the tour (the common case). The single popup shows cache details AND the
   * drop reason, so the gray "×" marker needs no competing click handler.
   */
  dropReason?: Tours.DropReason | null;
  /** The tour visits another stage of this one's Adventure Lab. */
  labInTour?: boolean;
  /** Extra walking metres this cache adds — budget hint for `budget`/`outlier`. */
  neededBudgetMeters?: number | null;
  /** Extra minutes this cache adds — time hint for `time`. */
  neededMinutes?: number | null;
  /** During an ad-hoc walk: make this the next stop (FR-T18). */
  onGoHereNext?: () => void;
  /** The user's saved tours this cache is in (ADR-0047). */
  savedTours?: readonly SavedTourRef[];
  /** Open one of those saved tours. */
  onOpenSavedTour?: (tourId: string) => void;
  /** This cache's visits on the opened tour's imported walks (ADR-0044). */
  walkVisits?: readonly CacheWalkVisit[];
  /**
   * The cache can't be visited as planned (ADR-0056): archived by its owner,
   * gone from the user's data (no details to load, nothing to mark found), or
   * temporarily disabled.
   */
  unavailable?: Tours.TourCacheStatus | null;
  /** Where the user's find record comes from (ADR-0057); null = none. */
  findSource?: FindSource | null;
  /** Which finds count as found for the user (Account, ADR-0057). */
  foundSource?: FoundSource;
}

/** The find's origin, said explicitly (ADR-0057). */
function findOriginCopy(
  findSource: FindSource,
  foundSource: FoundSource,
): string {
  if (findSource === "gpx-finds-import") return "Found on geocaching.com.";
  if (findSource === "adventure-lab") return "Completed in Adventure Lab.";
  return foundSource === "official"
    ? "Marked found in GCTP only — it doesn't count, you count official finds only (Account)."
    : "Found — marked in GCTP only, not (yet) found on geocaching.com.";
}

const UNAVAILABLE_COPY: Record<Tours.TourCacheStatus, string> = {
  missing:
    "No longer in your cache data — probably archived, or replaced by a newer import.",
  archived: "Archived by its owner — it can't be found any more.",
  disabled: "Temporarily disabled by its owner.",
  "probably-archived":
    "Probably archived — your newer pocket queries around here no longer include it. It comes back if a later import has it.",
};

export function CachePopup({
  code,
  name,
  type,
  difficulty,
  terrain,
  foundByMe,
  onToggleFound,
  notSent = false,
  notSaved = false,
  attributeIds = [],
  descriptionHints = [],
  stageCount = 0,
  adventureId = null,
  stageSequence = null,
  stageTotal = null,
  adventureSequential = null,
  adventureFoundCount = 0,
  adventureStageCount = 0,
  solved = false,
  onClearSolved,
  loadingDetail = false,
  detailNeedsConnection = false,
  online = true,
  dropReason = null,
  labInTour = false,
  neededBudgetMeters = null,
  neededMinutes = null,
  onGoHereNext,
  savedTours = [],
  walkVisits = [],
  onOpenSavedTour,
  unavailable = null,
  findSource = null,
  foundSource = "gctp",
}: CachePopupProps): JSX.Element {
  // Counting official finds only: a mark made here wouldn't count, and an
  // official find isn't ours to remove.
  const officialOnly = foundSource === "official";
  const gone = unavailable === "missing";
  const findIsSent = foundByMe && !notSent;
  const cantUnmark = !online && findIsSent && !officialOnly;
  const findNoteId = useId();
  const [clearingSolved, setClearingSolved] = useState(false);
  const unknown = loadingDetail && !detailNeedsConnection ? "…" : "?";
  const findNote = notSaved
    ? "Not saved. Try again when you’re online."
    : notSent
      ? "Not sent yet."
      : cantUnmark
        ? "Unmarking needs a connection."
        : null;

  const handleClearSolved = async () => {
    if (!onClearSolved) return;
    setClearingSolved(true);
    try {
      await onClearSolved();
    } finally {
      setClearingSolved(false);
    }
  };

  // Adventure Lab stages carry a Lab2Gpx-synthetic code (e.g. "LC28QT1"), not a
  // real GC code — so a coord.info/<code> link would 404. The geocaching.com
  // listing is also per-adventure, not per-stage; there is no stage-level page to
  // navigate to. Mark-as-found stays: that's tracked in our own DB.
  const isAdventureLab = type === "Adventure Lab";

  // Multi sub-type label (FR-SF2). 0 stages → field-puzzle multi
  // (owner expects you to derive the next coord on-site); 1-2 →
  // mini; 3+ → full.
  let multiLabel: string | null = null;
  if (type === "Multi") {
    const klass = classifyMulti(stageCount);
    if (klass === "field-puzzle") {
      multiLabel = "Field-puzzle multi (no stage waypoints)";
    } else if (klass === "mini") {
      multiLabel = `Mini-multi (${stageCount} stage${stageCount === 1 ? "" : "s"})`;
    } else {
      multiLabel = `Full multi (${stageCount} stages)`;
    }
  }

  return (
    <div className="cache-popup">
      <div className="cache-popup__title">
        <strong>{code}</strong> &middot; {type}
      </div>
      <div className="cache-popup__name">{name}</div>
      {!gone && (
        <div className="cache-popup__meta">
          D {difficulty ?? unknown} / T {terrain ?? unknown}
          {foundByMe && <span className="cache-popup__found-pill">Found</span>}
          {solved && <span className="cache-popup__found-pill">Solved</span>}
        </div>
      )}
      {findSource && (
        <div
          className={`cache-popup__meta cache-popup__find-origin${findSource === "manual" ? " cache-popup__find-origin--gctp" : ""}`}
        >
          {findOriginCopy(findSource, foundSource)}
        </div>
      )}
      {unavailable && (
        <div
          className={`cache-popup__meta cache-popup__unavailable${unavailable === "disabled" ? "" : " cache-popup__unavailable--dead"}`}
        >
          {UNAVAILABLE_COPY[unavailable]}
        </div>
      )}
      {dropReason && (
        <div className="cache-popup__meta cache-popup__drop-reason">
          {dropReason === "unreachable" && isAdventureLab && !labInTour
            ? LAB_UNREACHABLE_COPY
            : dropReasonCopy(dropReason, neededBudgetMeters, neededMinutes)}
        </div>
      )}
      {savedTours.map((t) => (
        <div key={t.id} className="cache-popup__meta cache-popup__saved-tour">
          In saved tour: “{t.name}”
          {onOpenSavedTour && (
            <>
              {" · "}
              <button
                type="button"
                className="cache-popup__inline-link"
                onClick={() => onOpenSavedTour(t.id)}
              >
                Open
              </button>
            </>
          )}
        </div>
      ))}
      {walkVisits.map((v) => (
        <div
          key={v.startedAt}
          className="cache-popup__meta cache-popup__walk-visit"
        >
          On your walk of {new Date(v.startedAt).toLocaleDateString()}:{" "}
          {v.passed ? "walked past" : `${Math.max(1, v.minutes)} min`} ·{" "}
          {OUTCOME_LABEL[v.outcome]}
        </div>
      ))}
      {solved && (
        <div className="cache-popup__meta cache-popup__meta--muted">
          Plotted at your solved coordinate.
        </div>
      )}
      {multiLabel && (
        <div className="cache-popup__meta cache-popup__meta--muted">
          {multiLabel}
        </div>
      )}
      {isAdventureLab && stageSequence != null && (
        <div className="cache-popup__meta cache-popup__meta--muted">
          {stageTotal != null
            ? `Stage ${stageSequence} of ${stageTotal}`
            : `Stage ${stageSequence}`}
          {adventureSequential ? " · Linear (visited in order)" : ""}
        </div>
      )}
      {isAdventureLab && adventureStageCount > 0 && (
        <div className="cache-popup__meta cache-popup__meta--muted">
          {adventureFoundCount === 0
            ? "Adventure: not started"
            : adventureFoundCount >= adventureStageCount
              ? "Adventure: completed ✓"
              : `Adventure: ${adventureFoundCount} of ${adventureStageCount} stages done`}
        </div>
      )}
      {gone ? null : loadingDetail ? (
        <div className="cache-popup__meta cache-popup__meta--muted">
          {detailNeedsConnection
            ? "Details need a connection."
            : "Loading details…"}
        </div>
      ) : (
        <AttributeChips
          attributeIds={attributeIds}
          descriptionHints={descriptionHints}
        />
      )}
      {/* Full description, the official hint, logs etc. aren't stored locally
          (and redistributing Groundspeak descriptions is a licensing concern),
          so link out to the canonical cache page which has all of it.
          Adventure Lab stages have no per-stage geocaching.com page and their
          code isn't a real GC code, so we show a note instead of a dead link. */}
      {isAdventureLab ? (
        adventureId ? (
          <a
            className="cache-popup__link"
            href={`https://labs.geocaching.com/goto/${adventureId}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open in Adventure Lab ↗
          </a>
        ) : (
          <div className="cache-popup__meta cache-popup__meta--muted">
            Adventure Lab stage — play it in the Adventure Lab app.
          </div>
        )
      ) : (
        <a
          className="cache-popup__link"
          href={`https://coord.info/${code}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Full details on geocaching.com ↗
        </a>
      )}
      {onGoHereNext &&
        !foundByMe &&
        (!unavailable || unavailable === "disabled") && (
          <button
            type="button"
            className="cache-popup__btn"
            onClick={onGoHereNext}
            disabled={!online}
            title={
              online ? undefined : "Changing the route needs a connection."
            }
          >
            Go here next
          </button>
        )}
      {!gone && (
        <>
          <button
            type="button"
            className={`cache-popup__btn${foundByMe ? " cache-popup__btn--unmark" : ""}`}
            onClick={(e) => {
              // Not the second tap of a double tap: it would undo the first.
              if (!cantUnmark && e.detail < 2) onToggleFound();
            }}
            disabled={officialOnly}
            // Still focusable: it can switch off while the user is on it.
            aria-disabled={cantUnmark || undefined}
            aria-describedby={findNote ? findNoteId : undefined}
            title={
              officialOnly
                ? "You count official finds only (Account): found status comes from geocaching.com and Adventure Lab."
                : undefined
            }
          >
            {foundByMe ? "Unmark as found" : "Mark as found"}
          </button>
          {/* Always there: a screen reader only announces a change of its text. */}
          <div id={findNoteId} className="cache-popup__find-note" role="status">
            {findNote}
          </div>
        </>
      )}
      {solved && onClearSolved && (
        <button
          type="button"
          className="cache-popup__btn cache-popup__btn--unmark"
          onClick={handleClearSolved}
          disabled={clearingSolved || !online}
          title={online ? undefined : "Editing coordinates needs a connection."}
        >
          {clearingSolved ? "Removing…" : "Remove solved coordinates"}
        </button>
      )}
    </div>
  );
}
