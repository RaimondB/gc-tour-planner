// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useRef, type JSX } from "react";
import { Download } from "lucide-react";
import type { PlanResult } from "@gctp/shared/tours";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { covers, tourArea, type MappedPlan } from "./map-area.js";
import {
  busyText,
  DEVICE_FULL,
  mayRemove,
  OFFLINE_MAP,
  SAVE_MAP,
  SAVING_FAILED,
  TOO_LARGE,
} from "./map-texts.js";
import { useMapSaving, useSavedMap } from "./SavedMapProvider.js";

const size = (bytes: number): string =>
  `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
const day = (iso: string): string =>
  new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });

/** In the opened tour's panel: save its map for offline use, or see that it is. */
export function SavedMapControl({
  tourId,
  plan,
}: {
  tourId: string;
  plan: MappedPlan & Pick<PlanResult, "totals">;
}): JSX.Element | null {
  const online = useOnline();
  const info = useSavedMap(tourId);
  const { state, save, cancel, remove } = useMapSaving(tourId);
  const main = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLSpanElement>(null);
  // Not known yet: a button that turns into something else gets tapped.
  if (info === undefined) return null;

  const busy = busyText(state);
  /** What it says, and the one thing to do about it. */
  const [text, action, onAction] = ((): [
    string,
    ("Cancel" | "Retry" | "Refresh" | "Save")?,
    (() => void)?,
  ] => {
    if (busy) return [busy, "Cancel", cancel];
    if (!online)
      return [
        info ? `${OFFLINE_MAP}, less detail` : "This tour has no offline map.",
      ];
    if (state?.status === "problem")
      switch (state.problem) {
        case "too-large":
          // Until the tour gets shorter: then it is worth another try.
          if (plan.totals.meters >= state.meters) return [TOO_LARGE];
          break;
        case "failed":
          return [
            info
              ? "Refresh failed. The old map is still saved."
              : SAVING_FAILED,
            "Retry",
            save,
          ];
        case "full":
          return [DEVICE_FULL, "Retry", save];
      }
    if (!info) return ["", "Save", save];
    return [
      covers(info.area, tourArea(plan))
        ? `${OFFLINE_MAP} · ${size(info.bytes)} · ${day(info.savedAt)}`
        : "The map doesn’t cover the whole tour.",
      "Refresh",
      save,
    ];
  })();

  const onRemove = () => {
    if (!mayRemove(online)) return;
    // This button goes away; the keyboard stays here. Offline it is the only one.
    (main.current ?? message.current)?.focus();
    void remove();
  };

  return (
    <div className="saved-map">
      {/* Always there: a screen reader only announces a change of its text. */}
      <span
        ref={message}
        tabIndex={-1}
        role="status"
        aria-live={busy ? "off" : "polite"}
      >
        {text}
      </span>
      {/* One button for all states, so that it keeps the keyboard focus. */}
      {action && (
        <button
          ref={main}
          type="button"
          className={action === "Save" ? "secondary" : "saved-map__action"}
          onClick={onAction}
        >
          {action === "Save" ? (
            <>
              <Download size={16} aria-hidden="true" /> {SAVE_MAP}
            </>
          ) : (
            action
          )}
        </button>
      )}
      {info && !busy && (
        <button type="button" className="saved-map__action" onClick={onRemove}>
          Remove
        </button>
      )}
    </div>
  );
}
