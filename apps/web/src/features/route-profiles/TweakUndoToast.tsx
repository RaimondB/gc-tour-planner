// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, type JSX } from "react";
import type { QuickTweaks } from "./planner-settings.js";
import { describeTweak, TWEAK_LABEL } from "./tweak-labels.js";
import type { TweakChange } from "./use-planner-settings.js";

/**
 * "Distance: 9 km · Undo" for a few seconds after any quick-tweak change —
 * from the profile bar or the map's radius handle (ADR-0046 §4). Shown at
 * the app level so it is visible even with the phone's sheet collapsed.
 */
export function TweakUndoToast({
  change,
  onUndo,
  onDismiss,
}: {
  change: TweakChange | null;
  onUndo: () => void;
  onDismiss: () => void;
}): JSX.Element | null {
  useEffect(() => {
    if (!change) return;
    const t = window.setTimeout(onDismiss, 5_000);
    return () => window.clearTimeout(t);
  }, [change, onDismiss]);
  if (!change) return null;
  return (
    <div className="profile-bar__toast" role="status">
      {TWEAK_LABEL[change.key]}:{" "}
      {describeTweak(
        change.key,
        change.value as Required<QuickTweaks>[typeof change.key],
      )}
      <button type="button" onClick={onUndo}>
        Undo
      </button>
    </div>
  );
}
