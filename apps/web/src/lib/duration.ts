// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/** A duration in minutes as "45 min", "2 h" or "1 h 5 min"; "—" if unknown. */
export function formatMinutes(min: number): string {
  if (!Number.isFinite(min) || min < 0) return "—";
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h} h` : `${h} h ${rem} min`;
}

/**
 * Walking time in minutes for a distance at the user's pace. The routing
 * engine's own seconds assume its default pace, so every time shown next to
 * the user's settings is derived from the distance instead.
 */
export function walkingMinutes(meters: number, kmh: number): number {
  return kmh > 0 ? (meters / 1000 / kmh) * 60 : Number.POSITIVE_INFINITY;
}
