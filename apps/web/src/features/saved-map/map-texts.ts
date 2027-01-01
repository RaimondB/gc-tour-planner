// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { SaveState } from "./save-states.js";

/** What the list of tours and a tour's panel both say about a map (FR-W9). */

export const OFFLINE_MAP = "Offline map";
export const SAVE_MAP = "Save map offline";
export const SAVING_FAILED = "Saving failed.";
export const DEVICE_FULL = "Not enough space on this device.";
export const TOO_LARGE = "This tour is too large to save its map.";

/** While it can be cancelled; undefined when nothing is being saved. */
export function busyText(state: SaveState | undefined): string | undefined {
  if (state?.status === "waiting") return "Waiting to save…";
  if (state?.status === "saving") return `Saving map… ${state.percent}%`;
  return undefined;
}

/** Online it is saved again with one tap, so only offline this asks first. */
export const mayRemove = (online: boolean): boolean =>
  online ||
  window.confirm(
    "Remove this offline map? Saving it again needs a connection.",
  );
