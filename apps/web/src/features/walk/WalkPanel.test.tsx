// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { JSX } from "react";
import { RouteProfileSettings } from "@gctp/shared/route-profiles";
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
vi.mock("./WalkSessionProvider.js", () => ({
  useWalk: () => ({ session, guard: null, error: null, replanning: false }),
}));

const { WalkBody, WalkPeek, WalkStartForm } = await import("./WalkPanel.js");

afterEach(cleanup);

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
