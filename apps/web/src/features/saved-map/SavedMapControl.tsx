// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useRef, type JSX } from "react";
import { Download } from "lucide-react";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { covers, tourArea, type MappedPlan } from "./map-area.js";
import { useSavedMap } from "./SavedMapProvider.js";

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
  plan: MappedPlan;
}): JSX.Element | null {
  const online = useOnline();
  const { info, state, save, cancel, remove } = useSavedMap(tourId);
  const main = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLSpanElement>(null);
  // Not known yet: a button that turns into something else gets tapped.
  if (info === undefined) return null;

  const saving = state?.status === "saving";
  const start = () => save(plan);
  /** What it says, and the one thing to do about it. */
  const [text, action, onAction] = ((): [
    string,
    ("Cancel" | "Try again" | "Refresh" | "Save")?,
    (() => void)?,
  ] => {
    if (saving) return [`Saving map… ${state.percent}%`, "Cancel", cancel];
    if (!online)
      return [info ? "Saved map, less detail" : "This tour’s map isn’t saved."];
    // Until the tour gets smaller: then it is worth another try.
    if (state?.problem === "too-large" && covers(tourArea(plan), state.tour))
      return ["This tour is too large to save its map."];
    switch (state?.problem) {
      case "failed":
        return [
          info
            ? "Map not refreshed. The old one is still saved."
            : "Map not saved.",
          "Try again",
          start,
        ];
      case "full":
        return [
          "Not enough space on this device.",
          info ? "Refresh" : "Save",
          start,
        ];
    }
    if (!info) return ["", "Save", start];
    return [
      covers(info.area, tourArea(plan))
        ? `Map saved · ${size(info.bytes)} · ${day(info.savedAt)}`
        : "The map doesn’t cover the whole tour.",
      "Refresh",
      start,
    ];
  })();

  const onRemove = () => {
    if (
      !online &&
      !window.confirm(
        "Remove this map? You need a connection to save it again.",
      )
    )
      return;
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
        aria-live={saving ? "off" : "polite"}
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
              <Download size={16} aria-hidden="true" /> Save map offline
            </>
          ) : (
            action
          )}
        </button>
      )}
      {info && !saving && (
        <button type="button" className="saved-map__action" onClick={onRemove}>
          Remove
        </button>
      )}
    </div>
  );
}
