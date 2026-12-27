// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { ProfileBar } from "./ProfileBar.js";
import {
  DEFAULT_PLANNER_SETTINGS,
  setTweak,
  tweakValues,
} from "./planner-settings.js";

afterEach(cleanup);

describe("ProfileBar", () => {
  it.each([
    [30, "30 min"],
    [65, "1 h 5 min"],
    [90, "1 h 30 min"],
    [120, "2 h"],
    [null, "No limit"],
  ])("shows a time of %s minutes as %s", (minutes, text) => {
    const state = setTweak(
      DEFAULT_PLANNER_SETTINGS,
      "durationMinutes",
      minutes,
    );
    render(
      <ProfileBar
        step="clusters"
        profiles={[]}
        state={state}
        tweaks={tweakValues(state)}
        savedProfile={undefined}
        onChoose={() => {}}
        onTweak={() => {}}
        onReset={() => {}}
        onEditProfile={() => {}}
      />,
    );
    const time = screen.getByRole("group", { name: "Time" });
    expect(within(time).getByRole("status").textContent).toBe(text);
  });
});
