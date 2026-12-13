// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { RouteProfileSettings } from "@gctp/shared/route-profiles";
import { DEFAULT_SEARCH } from "../../lib/search-params.js";
import { DEFAULT_PLAN_SETTINGS } from "../planning/PlannerSidebar.js";
import {
  DEFAULT_PLANNER_SETTINGS,
  editSettings,
  effectivePlanner,
  migrateLegacy,
  pickProfile,
  resetTweaks,
  setTweak,
  syncWithSaved,
  tweakValues,
  withTweaks,
  restoreStored,
} from "./planner-settings.js";
import { profileFromPlanner } from "./profile-mapping.js";

const forest = RouteProfileSettings.parse({
  search: { radiusM: 8_000 },
  filters: { types: ["Traditional"], excludeFound: true },
  budget: { distanceBudgetMeters: 8_000, durationMinutes: 180 },
  adventures: { include: false },
});
const quick = RouteProfileSettings.parse({
  search: { radiusM: 3_000 },
  budget: { distanceBudgetMeters: 5_000, durationMinutes: 60 },
});

describe("planner settings = profile + quick tweaks (ADR-0046)", () => {
  it("derives the effective planner state from the profile, tweaks, centre and display", () => {
    const s = setTweak(
      {
        ...pickProfile(DEFAULT_PLANNER_SETTINGS, {
          id: "p1",
          settings: forest,
        }),
        center: [5.9, 51.9],
      },
      "distanceBudgetMeters",
      10_000,
    );
    const e = effectivePlanner(s);
    expect(e.search.center).toEqual([5.9, 51.9]);
    expect(e.search.radiusM).toBe(8_000);
    expect(e.search.types).toEqual(["Traditional"]);
    expect(e.search.excludeFound).toBe(true);
    expect(e.plan.distanceBudgetMeters).toBe(10_000);
    expect(e.plan.durationMinutes).toBe(180);
    expect(e.plan.includeAdventuresInClustering).toBe(false);
  });

  it("stores a tweak only while it differs from the profile's default", () => {
    let s = pickProfile(DEFAULT_PLANNER_SETTINGS, {
      id: "p1",
      settings: forest,
    });
    s = setTweak(s, "adventuresInclude", true);
    expect(tweakValues(s)).toEqual({
      values: expect.objectContaining({
        adventuresInclude: true,
        radiusM: 8_000,
      }),
      changed: ["adventuresInclude"],
    });
    s = setTweak(s, "adventuresInclude", false); // back to the default
    expect(s.tweaks).toEqual({});
    expect(tweakValues(s).changed).toEqual([]);
  });

  it("time available can be switched off (null) as a tweak", () => {
    const s = setTweak(
      pickProfile(DEFAULT_PLANNER_SETTINGS, { id: "p1", settings: forest }),
      "durationMinutes",
      null,
    );
    expect(effectivePlanner(s).plan.durationMinutes).toBeNull();
    expect(tweakValues(s).changed).toEqual(["durationMinutes"]);
  });

  it("picking a profile starts from its defaults; reset clears the tweaks", () => {
    let s = pickProfile(DEFAULT_PLANNER_SETTINGS, {
      id: "p1",
      settings: forest,
    });
    s = setTweak(
      setTweak(s, "radiusM", 2_000),
      "startPreference",
      "user-supplied-point",
    );
    expect(resetTweaks(s).tweaks).toEqual({});
    s = pickProfile(s, { id: "p2", settings: quick });
    expect(s.tweaks).toEqual({});
    expect(effectivePlanner(s).search.radiusM).toBe(3_000);
    expect(effectivePlanner(s).plan.distanceBudgetMeters).toBe(5_000);
  });

  it("a full form edit splits into tweaks and unsaved profile changes", () => {
    const s = pickProfile(DEFAULT_PLANNER_SETTINGS, {
      id: "p1",
      settings: forest,
    });
    const tweakOnly = editSettings(s, withTweaks(forest, { radiusM: 4_000 }));
    expect(tweakOnly.tweaks).toEqual({ radiusM: 4_000 });
    expect(tweakOnly.unsaved).toBe(false);

    const filterEdit = editSettings(s, {
      ...forest,
      filters: { ...forest.filters, excludeFound: false },
    });
    expect(filterEdit.tweaks).toEqual({});
    expect(filterEdit.unsaved).toBe(true);
    expect(filterEdit.profile.filters.excludeFound).toBe(false);
    // The quick-tweak defaults of the copy are untouched by a filter edit.
    expect(filterEdit.profile.search.radiusM).toBe(8_000);
  });

  it("takes the server's version of an unchanged copy (edited elsewhere)", () => {
    const s = pickProfile(DEFAULT_PLANNER_SETTINGS, {
      id: "p1",
      settings: forest,
    });
    const edited = { ...forest, time: { ...forest.time, walkingKmh: 4.2 } };
    expect(
      syncWithSaved(s, { id: "p1", settings: edited }).profile.time.walkingKmh,
    ).toBe(4.2);
    expect(syncWithSaved(s, { id: "other", settings: edited })).toBe(s);
  });

  it("migrates the old full-copy state exactly, then splits off the tweaks once the profile is known", () => {
    const legacySearch = {
      ...DEFAULT_SEARCH,
      center: [5.9, 51.9] as [number, number],
      radiusM: 2_000,
      types: ["Traditional" as const],
      excludeFound: true,
    };
    const legacyPlan = {
      ...DEFAULT_PLAN_SETTINGS,
      distanceBudgetMeters: 8_000,
      durationMinutes: 180,
      includeAdventuresInClustering: false,
      showSavedTours: false,
    };
    const migrated = migrateLegacy({
      search: legacySearch,
      plan: legacyPlan,
      profileId: "p1",
    });

    // Nothing changes for the user on upgrade.
    expect(effectivePlanner(migrated).search).toEqual({ ...legacySearch });
    expect(profileFromPlanner(effectivePlanner(migrated))).toEqual(
      profileFromPlanner({ search: legacySearch, plan: legacyPlan }),
    );
    expect(migrated.display.showSavedTours).toBe(false);
    expect(migrated.unsaved).toBe(true);

    // The radius differs from the profile only: it becomes a quick tweak.
    const synced = syncWithSaved(migrated, { id: "p1", settings: forest });
    expect(synced.unsaved).toBe(false);
    expect(synced.tweaks).toEqual({ radiusM: 2_000 });
    expect(effectivePlanner(synced).search.radiusM).toBe(2_000);

    // A real difference outside the tweaks keeps it unsaved (offer to save later).
    const differs = syncWithSaved(migrated, {
      id: "p1",
      settings: {
        ...forest,
        filters: { ...forest.filters, excludeFound: false },
      },
    });
    expect(differs.unsaved).toBe(true);
  });

  it("migrates a state without a profile as plain custom settings", () => {
    const m = migrateLegacy({});
    expect(m.profileId).toBeNull();
    expect(m.unsaved).toBe(false);
    expect(effectivePlanner(m).search).toEqual(DEFAULT_SEARCH);
  });
});

describe("after saving in the profile panel", () => {
  it("adopts the saved profile and keeps tweaks that still differ", async () => {
    const { adoptSaved } = await import("./planner-settings.js");
    let s = pickProfile(DEFAULT_PLANNER_SETTINGS, {
      id: "p1",
      settings: forest,
    });
    s = setTweak(setTweak(s, "radiusM", 2_000), "distanceBudgetMeters", 10_000);
    const savedWithNewDefault = {
      ...forest,
      budget: { ...forest.budget, distanceBudgetMeters: 10_000 },
    };
    const after = adoptSaved(s, { id: "p1", settings: savedWithNewDefault });
    expect(after.tweaks).toEqual({ radiusM: 2_000 });
    expect(after.profile.budget.distanceBudgetMeters).toBe(10_000);
    expect(effectivePlanner(after).plan.distanceBudgetMeters).toBe(10_000);
    expect(after.unsaved).toBe(false);
  });
});

describe("filter summary", () => {
  it("lists only filters that narrow the caches — a landuse filter is never hidden", async () => {
    const { filterSummary } = await import("./profile-summary.js");
    expect(filterSummary(RouteProfileSettings.parse({}))).toEqual([]);
    expect(
      filterSummary(
        RouteProfileSettings.parse({
          filters: {
            types: ["Traditional"],
            difficulty: { min: 1, max: 2.5 },
            contexts: ["water"],
            excludeFound: true,
          },
        }),
      ),
    ).toEqual(["Traditional", "D ≤ 2.5", "Finds hidden", "Landuse: water"]);
  });
});

describe("restoring stored planner settings", () => {
  // Found while writing the ADR-0047 e2e: a stored state that's only partly
  // there (an older or damaged entry) crashed the app on load — "Cannot read
  // properties of undefined (reading 'search')".
  it("fills a partial stored state from the defaults, keeping what's there", () => {
    const r = restoreStored({ version: 2, center: [5.1, 52.1] });
    expect(r).not.toBeNull();
    expect(r!.center).toEqual([5.1, 52.1]);
    expect(r!.profile.search.radiusM).toBe(
      DEFAULT_PLANNER_SETTINGS.profile.search.radiusM,
    );
    expect(r!.tweaks).toEqual({});
    expect(r!.display).toEqual(DEFAULT_PLANNER_SETTINGS.display);
  });

  it("keeps a full stored state as it is", () => {
    const full = setTweak(DEFAULT_PLANNER_SETTINGS, "radiusM", 1500);
    expect(restoreStored(JSON.parse(JSON.stringify(full)))).toEqual(full);
  });

  it("ignores anything that isn't a version-2 state", () => {
    expect(restoreStored(null)).toBeNull();
    expect(restoreStored({ version: 1 })).toBeNull();
    expect(restoreStored("x")).toBeNull();
  });
});
