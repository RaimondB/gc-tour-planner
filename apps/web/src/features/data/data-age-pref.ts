// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/** localStorage key: the data-age map overlay is on (FR-I22). */
export const DATA_AGE_KEY = "gctp:show-data-age";

export function readLocalFlag(key: string): boolean {
  try {
    return globalThis.localStorage?.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function writeLocalFlag(key: string, on: boolean): void {
  try {
    if (on) globalThis.localStorage?.setItem(key, "1");
    else globalThis.localStorage?.removeItem(key);
  } catch {
    // Private mode / storage full: the switch just won't be remembered.
  }
}
