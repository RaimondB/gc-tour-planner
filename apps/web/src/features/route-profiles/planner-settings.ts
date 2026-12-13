// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { RouteProfileSettings } from "@gctp/shared/route-profiles";
import { DEFAULT_SEARCH, type SearchParams } from "../../lib/search-params.js";
import {
  DEFAULT_PLAN_SETTINGS,
  type PlanSettings,
} from "../planning/PlannerSidebar.js";
import {
  applyRouteProfile,
  canonical,
  profileFromPlanner,
  type PlannerState,
} from "./profile-mapping.js";

/**
 * Planner settings as a profile plus a few per-tour quick tweaks (ADR-0046).
 *
 * The profile holds what stays the same for all tours; the quick tweaks are
 * what changes per tour (radius, distance, time available, start point,
 * include Adventure Labs). Tweaks are stored only where they differ from the
 * profile's default, so "Reset to profile" is clearing them and picking a
 * profile starts from its defaults. Everything the rest of the app reads —
 * `SearchParams` + `PlanSettings` — is derived from this.
 */

export type StartPreference =
  RouteProfileSettings["parking"]["startPreference"];

/** The per-tour settings, as deviations from the profile's defaults. */
export interface QuickTweaks {
  radiusM?: number;
  distanceBudgetMeters?: number;
  /** null = no time limit. */
  durationMinutes?: number | null;
  startPreference?: StartPreference;
  adventuresInclude?: boolean;
}
export type QuickTweakKey = keyof QuickTweaks;
export const QUICK_TWEAK_KEYS: readonly QuickTweakKey[] = [
  "radiusM",
  "distanceBudgetMeters",
  "durationMinutes",
  "startPreference",
  "adventuresInclude",
];

export interface PlannerSettingsState {
  version: 2;
  /** The saved profile these settings come from; null = none chosen. */
  profileId: string | null;
  /** That profile's settings (a copy, so the planner works offline). */
  profile: RouteProfileSettings;
  /**
   * The copy differs from the saved profile in more than the quick tweaks
   * (migrated settings, or edits not yet saved). Cleared once it matches.
   */
  unsaved: boolean;
  tweaks: QuickTweaks;
  /** Search centre — never part of a profile. */
  center: [number, number];
  /** Map display toggles — never part of a profile. */
  display: { showLanduse: boolean; showSavedTours: boolean };
}

export const DEFAULT_PLANNER_SETTINGS: PlannerSettingsState = {
  version: 2,
  profileId: null,
  profile: RouteProfileSettings.parse({}),
  unsaved: false,
  tweaks: {},
  center: DEFAULT_SEARCH.center,
  display: {
    showLanduse: DEFAULT_SEARCH.showLanduse,
    showSavedTours: DEFAULT_PLAN_SETTINGS.showSavedTours,
  },
};

/**
 * A stored state, made whole: every part that's missing or malformed falls back
 * to the defaults, so an older or damaged entry can't crash the planner. Null
 * when it isn't a version-2 state at all (the caller migrates legacy keys).
 */
export function restoreStored(stored: unknown): PlannerSettingsState | null {
  if (!stored || typeof stored !== "object") return null;
  const s = stored as Partial<PlannerSettingsState>;
  if (s.version !== 2) return null;
  const d = DEFAULT_PLANNER_SETTINGS;
  const profile = RouteProfileSettings.safeParse(s.profile ?? {});
  const center =
    Array.isArray(s.center) &&
    s.center.length === 2 &&
    s.center.every((n) => typeof n === "number")
      ? s.center
      : d.center;
  return {
    version: 2,
    profileId: typeof s.profileId === "string" ? s.profileId : null,
    profile: profile.success ? profile.data : d.profile,
    unsaved: s.unsaved === true,
    tweaks: s.tweaks && typeof s.tweaks === "object" ? s.tweaks : {},
    center,
    display: { ...d.display, ...(s.display ?? {}) },
  };
}

/** The quick-tweak values a profile sets by default. */
export function profileTweakValues(
  p: RouteProfileSettings,
): Required<QuickTweaks> {
  return {
    radiusM: p.search.radiusM,
    distanceBudgetMeters: p.budget.distanceBudgetMeters,
    durationMinutes: p.budget.durationMinutes,
    startPreference: p.parking.startPreference,
    adventuresInclude: p.adventures.include,
  };
}

/** The profile with the quick tweaks applied. */
export function withTweaks(
  p: RouteProfileSettings,
  tweaks: QuickTweaks,
): RouteProfileSettings {
  const v = { ...profileTweakValues(p), ...defined(tweaks) };
  return {
    ...p,
    search: { ...p.search, radiusM: v.radiusM },
    budget: {
      ...p.budget,
      distanceBudgetMeters: v.distanceBudgetMeters,
      durationMinutes: v.durationMinutes,
    },
    parking: { ...p.parking, startPreference: v.startPreference },
    adventures: { ...p.adventures, include: v.adventuresInclude },
  };
}

/** The effective planner state the rest of the app reads. */
export function effectivePlanner(s: PlannerSettingsState): PlannerState {
  return applyRouteProfile(withTweaks(s.profile, s.tweaks), {
    search: {
      ...DEFAULT_SEARCH,
      center: s.center,
      showLanduse: s.display.showLanduse,
    },
    plan: {
      ...DEFAULT_PLAN_SETTINGS,
      showSavedTours: s.display.showSavedTours,
    },
  });
}

/** Current quick-tweak values, and which differ from the profile. */
export function tweakValues(s: PlannerSettingsState): {
  values: Required<QuickTweaks>;
  changed: QuickTweakKey[];
} {
  return {
    values: { ...profileTweakValues(s.profile), ...defined(s.tweaks) },
    changed: QUICK_TWEAK_KEYS.filter((k) => s.tweaks[k] !== undefined),
  };
}

/** Set one quick tweak; a value equal to the profile's default clears it. */
export function setTweak<K extends QuickTweakKey>(
  s: PlannerSettingsState,
  key: K,
  value: Required<QuickTweaks>[K],
): PlannerSettingsState {
  const tweaks = { ...s.tweaks };
  if (profileTweakValues(s.profile)[key] === value) delete tweaks[key];
  else tweaks[key] = value;
  return { ...s, tweaks };
}

export function resetTweaks(s: PlannerSettingsState): PlannerSettingsState {
  return { ...s, tweaks: {} };
}

/** Choosing a profile starts from its defaults: the tweaks are cleared. */
export function pickProfile(
  s: PlannerSettingsState,
  picked: { id: string; settings: RouteProfileSettings } | null,
): PlannerSettingsState {
  return {
    ...s,
    profileId: picked?.id ?? null,
    profile: picked ? picked.settings : s.profile,
    unsaved: false,
    tweaks: {},
  };
}

/**
 * Apply a full profile-shaped edit (the current, pre-panel planner form):
 * changes to quick-tweak fields become tweaks; anything else edits the
 * profile copy and marks it unsaved.
 */
export function editSettings(
  s: PlannerSettingsState,
  next: RouteProfileSettings,
): PlannerSettingsState {
  const nextTweakValues = profileTweakValues(next);
  const base = profileTweakValues(s.profile);
  const tweaks: QuickTweaks = {};
  for (const k of QUICK_TWEAK_KEYS) {
    if (nextTweakValues[k] !== base[k])
      (tweaks as Record<string, unknown>)[k] = nextTweakValues[k];
  }
  // The rest of `next`, with the tweak fields held at the profile's defaults.
  const rest = withTweaks(next, base);
  const restChanged = canonical(rest) !== canonical(s.profile);
  return {
    ...s,
    profile: restChanged ? rest : s.profile,
    unsaved: s.unsaved || restChanged,
    tweaks,
  };
}

/**
 * The profile was just saved from the panel (edited, or saved as a new one):
 * adopt it as the active profile and its settings, keep the user's quick
 * tweaks — except those that now equal the new defaults.
 */
export function adoptSaved(
  s: PlannerSettingsState,
  saved: { id: string; settings: RouteProfileSettings },
): PlannerSettingsState {
  const base = profileTweakValues(saved.settings);
  const tweaks: QuickTweaks = {};
  for (const k of QUICK_TWEAK_KEYS) {
    const v = s.tweaks[k];
    if (v !== undefined && v !== base[k])
      (tweaks as Record<string, unknown>)[k] = v;
  }
  return {
    ...s,
    profileId: saved.id,
    profile: saved.settings,
    unsaved: false,
    tweaks,
  };
}

/** Apply settings without a saved profile behind them ("custom settings"). */
export function applyUnsavedSettings(
  s: PlannerSettingsState,
  settings: RouteProfileSettings,
): PlannerSettingsState {
  return { ...s, profileId: null, profile: settings, unsaved: false };
}

/**
 * Bring the copy in line with the saved profile once the server's profiles
 * are known. Unchanged copy → take the server's version (it may have been
 * edited elsewhere). Unsaved copy → split off quick-tweak differences; if the
 * rest then matches, it is no longer unsaved.
 */
export function syncWithSaved(
  s: PlannerSettingsState,
  saved: { id: string; settings: RouteProfileSettings } | undefined,
): PlannerSettingsState {
  if (!s.profileId || !saved || saved.id !== s.profileId) return s;
  if (!s.unsaved) {
    return canonical(saved.settings) === canonical(s.profile)
      ? s
      : { ...s, profile: saved.settings };
  }
  const current = { ...profileTweakValues(s.profile), ...defined(s.tweaks) };
  const base = profileTweakValues(saved.settings);
  const tweaks: QuickTweaks = {};
  for (const k of QUICK_TWEAK_KEYS) {
    if (current[k] !== base[k])
      (tweaks as Record<string, unknown>)[k] = current[k];
  }
  const rest = withTweaks(s.profile, base);
  return canonical(rest) === canonical(saved.settings)
    ? { ...s, profile: saved.settings, unsaved: false, tweaks }
    : s;
}

/**
 * The planner state before ADR-0046: a full copy of every setting. Kept
 * exactly — the whole copy becomes the profile copy (marked unsaved when a
 * profile was chosen, so syncWithSaved can split the tweaks off later).
 */
export function migrateLegacy(legacy: {
  search?: Partial<SearchParams> | null;
  plan?: Partial<PlanSettings> | null;
  profileId?: string | null;
}): PlannerSettingsState {
  const search = {
    ...DEFAULT_SEARCH,
    ...(legacy.search ?? {}),
  } as SearchParams;
  const plan = {
    ...DEFAULT_PLAN_SETTINGS,
    ...(legacy.plan ?? {}),
  } as PlanSettings;
  const profileId = legacy.profileId ?? null;
  return {
    version: 2,
    profileId,
    profile: profileFromPlanner({ search, plan }),
    unsaved: profileId !== null,
    tweaks: {},
    center: search.center,
    display: {
      showLanduse: search.showLanduse,
      showSavedTours: plan.showSavedTours,
    },
  };
}

function defined(t: QuickTweaks): QuickTweaks {
  return Object.fromEntries(
    Object.entries(t).filter(([, v]) => v !== undefined),
  ) as QuickTweaks;
}
