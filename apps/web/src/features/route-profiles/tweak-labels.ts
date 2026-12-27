// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { formatMinutes } from "../../lib/duration.js";
import type { QuickTweakKey, StartPreference } from "./planner-settings.js";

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
export const hours = (min: number | null) =>
  min === null ? "No limit" : formatMinutes(min);
