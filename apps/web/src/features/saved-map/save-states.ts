// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/** A map that is being saved, or how that ended when it didn't go well. */
export type SaveState =
  /** For its turn: one map at a time, in all tabs together. */
  | { status: "waiting" }
  | { status: "saving"; percent: number }
  | { status: "problem"; problem: "failed" | "full" }
  /** `meters`: how long the tour was then. */
  | { status: "problem"; problem: "too-large"; meters: number };

/**
 * The state of each tour's map. Not React state: it changes with every percent,
 * and in a long list only the tour that is being saved should be drawn again.
 */
export interface SaveStates {
  get: (tourId: string) => SaveState | undefined;
  /** Without a state there is nothing to tell any more. */
  set: (tourId: string, state?: SaveState) => void;
  clear: () => void;
  subscribe: (listener: () => void) => () => void;
}

export function createSaveStates(): SaveStates {
  const states = new Map<string, SaveState>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    get: (tourId) => states.get(tourId),
    set: (tourId, state) => {
      if (state) states.set(tourId, state);
      else states.delete(tourId);
      changed();
    },
    clear: () => {
      states.clear();
      changed();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
