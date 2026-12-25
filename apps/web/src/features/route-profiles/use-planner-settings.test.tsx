// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { DEFAULT_SEARCH } from "../../lib/search-params.js";
import { setCurrentAccount } from "../../lib/account-storage.js";
import { DEFAULT_PLAN_SETTINGS } from "../planning/PlannerSidebar.js";

// No server in this test: the profile list stays empty.
vi.mock("../../lib/api.js", () => ({
  listRouteProfiles: () => Promise.resolve([]),
}));

const { usePlannerSettings } = await import("./use-planner-settings.js");

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  localStorage.clear();
  setCurrentAccount("anna");
});
afterEach(() => localStorage.clear());

describe("usePlannerSettings storage (ADR-0046)", () => {
  it("migrates the old stored settings without changing what the planner uses", async () => {
    const search = {
      ...DEFAULT_SEARCH,
      center: [5.9, 51.9],
      radiusM: 2_500,
      excludeFound: true,
    };
    const plan = {
      ...DEFAULT_PLAN_SETTINGS,
      distanceBudgetMeters: 6_000,
      showSavedTours: false,
    };
    localStorage.setItem("gctp:account:anna:search", JSON.stringify(search));
    localStorage.setItem(
      "gctp:account:anna:plan-settings",
      JSON.stringify(plan),
    );
    localStorage.setItem(
      "gctp:account:anna:route-profile-id",
      JSON.stringify(null),
    );

    const { result } = renderHook(() => usePlannerSettings(), { wrapper });
    expect(result.current.params).toEqual(search);
    expect(result.current.planSettings.distanceBudgetMeters).toBe(6_000);
    expect(result.current.planSettings.showSavedTours).toBe(false);
    await waitFor(() =>
      expect(
        localStorage.getItem("gctp:account:anna:planner-settings"),
      ).toContain('"version":2'),
    );
  });

  it("loads a partial stored state instead of crashing", () => {
    // Regression: an incomplete `gctp:account:anna:planner-settings` (older or damaged)
    // crashed the app — "Cannot read properties of undefined (reading 'search')".
    localStorage.setItem(
      "gctp:account:anna:planner-settings",
      JSON.stringify({ version: 2, center: [5.1, 52.1] }),
    );
    const { result } = renderHook(() => usePlannerSettings(), { wrapper });
    expect(result.current.params.center).toEqual([5.1, 52.1]);
    expect(result.current.params.radiusM).toBe(DEFAULT_SEARCH.radiusM);
  });

  it("remembers quick tweaks across a reload", async () => {
    const first = renderHook(() => usePlannerSettings(), { wrapper });
    act(() =>
      first.result.current.setQuickTweak("distanceBudgetMeters", 12_000),
    );
    act(() => first.result.current.setQuickTweak("adventuresInclude", false));
    await waitFor(() =>
      expect(
        localStorage.getItem("gctp:account:anna:planner-settings"),
      ).toContain("12000"),
    );
    first.unmount();

    const again = renderHook(() => usePlannerSettings(), { wrapper });
    expect(again.result.current.planSettings.distanceBudgetMeters).toBe(12_000);
    expect(
      again.result.current.planSettings.includeAdventuresInClustering,
    ).toBe(false);
    expect(again.result.current.tweaks.changed.sort()).toEqual([
      "adventuresInclude",
      "distanceBudgetMeters",
    ]);
  });
});
