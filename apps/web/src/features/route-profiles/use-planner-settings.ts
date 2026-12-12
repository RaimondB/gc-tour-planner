// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  RouteProfile,
  RouteProfileSettings,
} from "@gctp/shared/route-profiles";
import { listRouteProfiles } from "../../lib/api.js";
import type { SearchParams } from "../../lib/search-params.js";
import type { PlanSettings } from "../planning/PlannerSidebar.js";
import {
  adoptSaved,
  applyUnsavedSettings,
  editSettings,
  effectivePlanner,
  migrateLegacy,
  pickProfile,
  resetTweaks,
  setTweak,
  syncWithSaved,
  tweakValues,
  type PlannerSettingsState,
  type QuickTweakKey,
  type QuickTweaks,
} from "./planner-settings.js";
import { profileFromPlanner } from "./profile-mapping.js";
import { ROUTE_PROFILES_KEY } from "./RouteProfilesSection.js";

const KEY = "gctp:planner-settings";

/** A quick-tweak change that can still be undone. */
export interface TweakChange {
  id: number;
  key: QuickTweakKey;
  prev: unknown;
  value: unknown;
}
/** Where the planner kept its full settings copy before ADR-0046. */
const LEGACY = {
  search: "gctp:search",
  plan: "gctp:plan-settings",
  profileId: "gctp:route-profile-id",
};

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as T);
  } catch {
    return null;
  }
}

function load(): PlannerSettingsState {
  const stored = read<PlannerSettingsState>(KEY);
  if (stored && stored.version === 2) return stored;
  return migrateLegacy({
    search: read<Partial<SearchParams>>(LEGACY.search),
    plan: read<Partial<PlanSettings>>(LEGACY.plan),
    profileId: read<string | null>(LEGACY.profileId),
  });
}

/**
 * The planner's settings (ADR-0046): the active profile + remembered quick
 * tweaks + search centre + display toggles, persisted on this device and
 * kept in line with the saved profiles. Exposes the derived `params` and
 * `planSettings` the rest of the planner reads.
 */
export function usePlannerSettings() {
  const [state, setState] = useState<PlannerSettingsState>(load);
  const stateRef = useRef(state);
  stateRef.current = state;
  /** The last quick-tweak change, for the Undo message (bar or radius handle). */
  const [lastChange, setLastChange] = useState<TweakChange | null>(null);
  const written = useRef<string | null>(null);
  useEffect(() => {
    try {
      const json = JSON.stringify(state);
      if (json !== written.current) {
        localStorage.setItem(KEY, json);
        written.current = json;
      }
    } catch {
      /* storage unavailable: settings stay for this session */
    }
  }, [state]);

  // Keep the profile copy in line with the server (edited elsewhere, or a
  // migrated copy whose tweaks can now be split off).
  const profiles = useQuery({
    queryKey: ROUTE_PROFILES_KEY,
    queryFn: listRouteProfiles,
    staleTime: 5 * 60_000,
  });
  const savedProfile = profiles.data?.find((p) => p.id === state.profileId);
  useEffect(() => {
    if (savedProfile) setState((s) => syncWithSaved(s, savedProfile));
  }, [savedProfile]);

  const planner = useMemo(() => effectivePlanner(state), [state]);
  const plannerProfile = useMemo(() => profileFromPlanner(planner), [planner]);

  const setCenter = useCallback(
    (center: [number, number]) => setState((s) => ({ ...s, center })),
    [],
  );
  const setCenterAndRadius = useCallback(
    (center: [number, number], radiusM: number) =>
      setState((s) => setTweak({ ...s, center }, "radiusM", radiusM)),
    [],
  );
  const setQuickTweak = useCallback(
    <K extends QuickTweakKey>(key: K, value: Required<QuickTweaks>[K]) => {
      const prev = tweakValues(stateRef.current).values[key];
      if (prev === value) return;
      setState((s) => setTweak(s, key, value));
      setLastChange({ id: Date.now(), key, prev, value });
    },
    [],
  );
  const undoLastChange = useCallback(() => {
    setLastChange((c) => {
      if (c) setState((s) => setTweak(s, c.key, c.prev as never));
      return null;
    });
  }, []);
  const dismissLastChange = useCallback(() => setLastChange(null), []);

  const resetQuickTweaks = useCallback(() => setState(resetTweaks), []);
  const choose = useCallback(
    (p: RouteProfile | null) =>
      setState((s) => pickProfile(s, p && { id: p.id, settings: p.settings })),
    [],
  );
  /** The profile panel saved (edited or created) a profile. */
  const profileSaved = useCallback(
    (p: RouteProfile) =>
      setState((s) => adoptSaved(s, { id: p.id, settings: p.settings })),
    [],
  );
  /** The profile panel applied custom settings without saving a profile. */
  const applyUnsaved = useCallback(
    (settings: RouteProfileSettings) =>
      setState((s) => applyUnsavedSettings(s, settings)),
    [],
  );
  /** A profile-shaped edit from the current (pre-panel) planner form. */
  const editProfileSettings = useCallback(
    (next: RouteProfileSettings) => setState((s) => editSettings(s, next)),
    [],
  );
  /** A SearchParams edit (filters, radius, centre, landuse toggle). */
  const editSearch = useCallback(
    (next: SearchParams) =>
      setState((s) => {
        const current = effectivePlanner(s);
        const edited = editSettings(
          s,
          profileFromPlanner({ search: next, plan: current.plan }),
        );
        return {
          ...edited,
          center: next.center,
          display: { ...edited.display, showLanduse: next.showLanduse },
        };
      }),
    [],
  );
  /** A PlanSettings edit (plan settings + the saved-tours toggle). */
  const editPlan = useCallback(
    (next: PlanSettings) =>
      setState((s) => {
        const current = effectivePlanner(s);
        const edited = editSettings(
          s,
          profileFromPlanner({ search: current.search, plan: next }),
        );
        return {
          ...edited,
          display: { ...edited.display, showSavedTours: next.showSavedTours },
        };
      }),
    [],
  );

  return {
    state,
    params: planner.search,
    planSettings: planner.plan,
    plannerProfile,
    tweaks: tweakValues(state),
    savedProfile,
    profiles: profiles.data,
    profileSaved,
    applyUnsaved,
    setCenter,
    setCenterAndRadius,
    setQuickTweak,
    lastChange,
    undoLastChange,
    dismissLastChange,
    resetQuickTweaks,
    chooseProfile: choose,
    editProfileSettings,
    editSearch,
    editPlan,
  };
}
