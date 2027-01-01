// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import { Check, Download } from "lucide-react";
import { useOnline } from "../shell/ConnectivityProvider.js";
import {
  busyText,
  DEVICE_FULL,
  mayRemove,
  OFFLINE_MAP,
  SAVE_MAP,
  SAVING_FAILED,
  TOO_LARGE,
} from "./map-texts.js";
import { useMapSaving } from "./SavedMapProvider.js";

/**
 * In the list of tours, one line per tour: whether it has an offline map, and
 * the one thing to do about that. Size, date and refreshing are in the tour's
 * panel (`SavedMapControl`).
 */
export function TourMapLine({
  tourId,
  name,
  meters,
  hasMap,
  onRemove,
}: {
  tourId: string;
  name: string;
  /** How long the tour is now. */
  meters: number;
  /** Whether its map is on this device; undefined until that is known. */
  hasMap: boolean | undefined;
  /** Just before the map goes: this line may go with it. */
  onRemove: () => void;
}): JSX.Element | null {
  const online = useOnline();
  const { state, save, cancel, remove } = useMapSaving(tourId);

  const removeMap = () => {
    if (!mayRemove(online)) return;
    onRemove();
    void remove();
  };
  const busy = busyText(state);
  /** What it says, its button, and that button's name for a screen reader. */
  const [text, action, label, onAction] = ((): [
    string,
    string?,
    string?,
    (() => void)?,
  ] => {
    // Not known yet: a button that turns into something else gets tapped.
    if (hasMap === undefined) return [""];
    if (busy)
      return [busy, "Cancel", `Cancel saving the map of ${name}`, cancel];
    // After a refresh that failed the old map is still there.
    if (hasMap)
      return [
        OFFLINE_MAP,
        "Remove",
        `Remove offline map of ${name}`,
        removeMap,
      ];
    const retry = ["Retry", `Retry saving the map of ${name}`, save] as const;
    if (state?.status === "problem")
      switch (state.problem) {
        case "too-large":
          // Until the tour gets shorter: then it is worth another try.
          if (meters >= state.meters) return [TOO_LARGE];
          break;
        case "failed":
          return online ? [SAVING_FAILED, ...retry] : [SAVING_FAILED];
        case "full":
          return online ? [DEVICE_FULL, ...retry] : [DEVICE_FULL];
      }
    return online ? ["", SAVE_MAP, `${SAVE_MAP}: ${name}`, save] : [""];
  })();
  // Offline without a map there is nothing to say or do.
  if (hasMap !== undefined && !text && !action) return null;

  return (
    <div className="tours-list__map">
      {/* Always there: a screen reader only announces a change of its text. */}
      <span role="status" aria-live={busy ? "off" : "polite"}>
        {hasMap && !busy && <Check size={14} aria-hidden="true" />}
        {text}
      </span>
      {/* One button for all states, so that it keeps the keyboard focus. */}
      {action && (
        <button
          type="button"
          className="tours-list__map-action"
          aria-label={label}
          // The second tap of a double tap would undo what the first one did.
          onClick={(e) => e.detail < 2 && onAction?.()}
        >
          {action === SAVE_MAP && <Download size={14} aria-hidden="true" />}
          {action}
        </button>
      )}
    </div>
  );
}
