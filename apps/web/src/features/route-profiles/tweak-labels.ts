// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type {
  QuickTweakKey,
  QuickTweaks,
  StartPreference,
} from "./planner-settings.js";

export const STARTS: { value: StartPreference; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "parking-waypoint", label: "Cache parking" },
  { value: "osm-parking", label: "Car park" },
  { value: "osrm-nearest-road", label: "Nearest road" },
  { value: "user-supplied-point", label: "Pick on map" },
];

export const TWEAK_LABEL: Record<QuickTweakKey, string> = {
  radiusM: "Radius",
  distanceBudgetMeters: "Distance",
  durationMinutes: "Time",
  startPreference: "Start",
  adventuresInclude: "Adventure Labs",
};

export const km = (m: number) =>
  `${Number.isInteger(m / 1000) ? m / 1000 : (m / 1000).toFixed(1)} km`;
export function hours(min: number | null): string {
  if (min === null) return "No limit";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m}`;
}
export function describeTweak(
  key: QuickTweakKey,
  v: Required<QuickTweaks>[QuickTweakKey],
): string {
  switch (key) {
    case "radiusM":
    case "distanceBudgetMeters":
      return km(v as number);
    case "durationMinutes":
      return hours(v as number | null);
    case "startPreference":
      return STARTS.find((s) => s.value === v)?.label ?? String(v);
    case "adventuresInclude":
      return v ? "included" : "left out";
  }
}
