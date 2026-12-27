// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/** The time of day in the user's own time zone and notation, as "14:35". */
export const hhmm = (d: Date | string): string =>
  new Date(d).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
