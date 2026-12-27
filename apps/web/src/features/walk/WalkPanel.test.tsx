// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { JSX } from "react";
import { RouteProfileSettings } from "@gctp/shared/route-profiles";
import type { GuardState, GuardStatus } from "./deadline-guard.js";
import type { WalkSession } from "./walk-session.js";

let profileMinutes = 120;
vi.mock("../../lib/api.js", () => ({
  listRouteProfiles: () => {
    const settings = RouteProfileSettings.parse({});
    settings.budget.durationMinutes = profileMinutes;
    return Promise.resolve([{ id: "p1", name: "Test", settings }]);
  },
  saveTour: vi.fn(),
}));
vi.mock("../../lib/persistent-state.js", async () => {
  const { useState } = await import("react");
  return { useAccountState: (_key: string, first: unknown) => useState(first) };
});
vi.mock("../location/LocationProvider.js", () => ({
  useLocation: () => ({ position: [5, 52], enabled: true, enable: () => {} }),
}));
vi.mock("../shell/ConnectivityProvider.js", () => ({ useOnline: () => true }));
let session: WalkSession | null = null;
let guard: GuardState | null = null;
const previewLock = vi.fn();
const lockNext = vi.fn();
vi.mock("./WalkSessionProvider.js", () => ({
  useWalk: () => ({
    session,
    guard,
    error: null,
    replanning: false,
    previewLock,
    lockNext,
  }),
}));

const { WalkBody, WalkPeek, WalkStartForm, useGoHereNext } = await import(
  "./WalkPanel.js"
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  session = null;
  guard = null;
});

const show = (ui: JSX.Element) =>
  render(
    <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>,
  );

const CASES = [
  [30, "30 min"],
  [65, "1 h 5 min"],
  [90, "1 h 30 min"],
  [120, "2 h"],
] as const;

describe("the time for a walk", () => {
  it("is offered as choices", () => {
    show(
      <WalkStartForm
        picked={{ start: null, end: null }}
        pickTarget={null}
        onPickTargetChange={() => {}}
        tourParking={null}
        onCancel={() => {}}
      />,
    );
    const choices = screen.getByRole("group", { name: "Walk duration" });
    expect(
      within(choices)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["30 min", "1 h", "1 h 30 min", "2 h", "3 h", "4 h"]);
  });

  it.each(CASES)(
    "is on the start button and in the note: %i minutes",
    async (minutes, text) => {
      profileMinutes = minutes;
      show(
        <WalkStartForm
          picked={{ start: [5, 52], end: null }}
          pickTarget={null}
          onPickTargetChange={() => {}}
          tourParking={null}
          onCancel={() => {}}
        />,
      );
      await screen.findByRole("option", { name: "Test" });
      fireEvent.click(screen.getByLabelText("A point on the map"));
      expect(
        screen.getByRole("button", { name: /^Start walk/ }).textContent,
      ).toBe(`Start walk · ${text}`);
      expect(screen.getByText(/when you reach the start point/)).toHaveProperty(
        "textContent",
        `The ${text} start when you reach the start point.`,
      );
    },
  );

  it.each(CASES)(
    "is shown until the start point is reached: %i minutes",
    (minutes, text) => {
      session = {
        profileName: "Test",
        pendingStart: true,
        durationMinutes: minutes,
        deadline: "2030-06-01T12:00:00.000Z",
        startPoint: [5.2, 52],
        plan: null,
        log: [],
        knownStops: {},
        pendingFinds: [],
      } as unknown as WalkSession;
      show(
        <>
          <WalkPeek onShowPlanner={() => {}} />
          <WalkBody />
        </>,
      );
      expect(screen.getByRole("status").textContent).toBe(
        `Not started yet — your ${text} start when you reach the start point.`,
      );
      expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(
        `Test · ${text} from the start point`,
      );
    },
  );
});

describe("the time home, spare and late", () => {
  const guardIn = (status: GuardStatus, minutes: number): GuardState => ({
    status,
    leaveBy: new Date(2030, 5, 1, 12),
    slackMinutes: minutes,
    minutesHome: minutes,
    fromPlan: false,
  });
  const walking = (plan: unknown) =>
    ({
      pendingStart: false,
      returnPoint: [5, 52],
      lockedNextId: null,
      atCache: null,
      plan,
      log: [],
      knownStops: {},
      pendingFinds: [],
    }) as unknown as WalkSession;

  it.each([
    [44.6, "45 min"],
    [172.4, "2 h 52 min"],
    [250, "4 h 10 min"],
    [0, "0 min"],
  ])("%d minutes home reads %s", (minutes, text) => {
    session = walking(null);
    guard = guardIn("late", minutes);
    show(<WalkPeek onShowPlanner={() => {}} />);
    expect(screen.getByRole("status").textContent).toBe(
      `You're past your deadline — about ${text} home`,
    );
    cleanup();
    guard = guardIn("head-back", minutes);
    show(<WalkPeek onShowPlanner={() => {}} />);
    expect(screen.getByRole("status").textContent).toBe(
      `Head back now — about ${text} home`,
    );
  });

  it.each([
    [44.6, "45 min"],
    [172.4, "2 h 52 min"],
    [0, "0 min"],
    // An older plan can have used up its spare time while home is still near.
    [-7.2, "-7 min"],
  ])("%d minutes spare reads %s", (minutes, text) => {
    session = walking(null);
    guard = guardIn("ok", minutes);
    show(<WalkPeek onShowPlanner={() => {}} />);
    expect(screen.getByRole("status").textContent).toMatch(
      new RegExp(`^Leave the last cache by .+ · ${text} spare$`),
    );
  });

  it.each([
    [12.4, "12 min"],
    [95, "1 h 35 min"],
    [0, "0 min"],
  ])("a plan that is %s minutes late reads %s", (minutes, text) => {
    session = walking({
      feasible: false,
      reason: "Too far.",
      order: [],
      lateByMinutes: minutes,
    });
    show(<WalkPeek onShowPlanner={() => {}} />);
    expect(screen.getByRole("alert").textContent).toBe(
      `Too far. (~${text} late)`,
    );
  });

  it.each([
    [12.4, "12 min"],
    [95, "1 h 35 min"],
    [undefined, "0 min"],
  ])("asks before going %s minutes late: %s", async (minutes, text) => {
    previewLock.mockResolvedValue({ feasible: false, lateByMinutes: minutes });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { result } = renderHook(() => useGoHereNext());
    await act(() => result.current.goHereNext(7));
    expect(confirm).toHaveBeenCalledWith(
      `Going there first gets you back about ${text} late. Go anyway?`,
    );
    expect(lockNext).not.toHaveBeenCalled();
  });
});
