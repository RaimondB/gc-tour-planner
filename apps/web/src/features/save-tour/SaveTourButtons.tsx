// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import { Save } from "lucide-react";
import { usePlanningSession } from "../planning/PlanningSessionProvider.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { OFFLINE_REASON } from "../shell/offline-reason.js";
import type { TourSaving } from "./use-save-tour.js";

/** Why the last save of the tour on screen failed; nothing when it didn't. */
export function SaveFailedMessage(): JSX.Element | null {
  const { saveFailed } = usePlanningSession();
  if (!saveFailed) return null;
  return (
    <p className="error" role="alert">
      {saveFailed === "gone"
        ? "This tour no longer exists. Save it as a copy."
        : "Not saved. Check your connection and try again."}
    </p>
  );
}

/**
 * Save tour, or Save changes and Save as a copy for a tour that was saved
 * before. They go away with the Tour step, so `useSaveTour` is called by the
 * map page, not here.
 */
export function SaveTourButtons({
  justSaved,
  onSaveNew,
  onSaveChanges,
}: TourSaving): JSX.Element {
  const { editingTour, saving } = usePlanningSession();
  const online = useOnline();
  return editingTour ? (
    <>
      <button
        type="button"
        className="primary"
        onClick={onSaveChanges}
        disabled={!!saving || !online}
        title={
          !online
            ? OFFLINE_REASON
            : `Overwrite “${editingTour.name}” with your edits.`
        }
      >
        {saving === "saving" ? (
          "Saving…"
        ) : saving === "preview" ? (
          "Capturing preview…"
        ) : justSaved ? (
          "Saved ✓"
        ) : (
          <>
            <Save size={16} aria-hidden="true" /> Save changes
          </>
        )}
      </button>
      <button
        type="button"
        onClick={onSaveNew}
        disabled={!!saving || !online}
        title="Save these edits as a separate new tour, keeping the original."
      >
        Save as a copy
      </button>
    </>
  ) : (
    <button
      type="button"
      className="primary"
      onClick={onSaveNew}
      disabled={!!saving || !online}
      title={
        !online
          ? OFFLINE_REASON
          : "Save this tour to My Tours so you can re-open it later."
      }
    >
      {saving === "saving" ? (
        "Saving…"
      ) : saving === "preview" ? (
        "Capturing preview…"
      ) : (
        <>
          <Save size={16} aria-hidden="true" /> Save tour
        </>
      )}
    </button>
  );
}
