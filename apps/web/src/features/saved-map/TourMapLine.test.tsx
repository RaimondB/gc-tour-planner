// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { JSX } from "react";
import { createSaveStates, type SaveState } from "./save-states.js";

const connection = vi.hoisted(() => ({ online: true }));
vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => connection.online,
}));
/** Saving itself is tested with the tour's panel (`SavedMapControl.test.tsx`). */
const maps = vi.hoisted(() => ({
  tours: new Set() as Set<string> | undefined,
  state: undefined as unknown,
  save: vi.fn(),
  cancel: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("./SavedMapProvider.js", () => ({
  useToursWithMap: () => maps.tours,
  useMapSaving: () => maps,
}));
const { TourMapLine } = await import("./TourMapLine.js");

const onRemove = vi.fn();
const line = (meters = 5_000): JSX.Element => (
  <TourMapLine
    tourId="a"
    name="Forest loop"
    meters={meters}
    onRemove={onRemove}
  />
);
const text = () => document.body.textContent?.trim();

beforeEach(() => {
  connection.online = true;
  maps.tours = new Set();
  maps.state = undefined;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const failed: SaveState = { status: "problem", problem: "failed" };
const full: SaveState = { status: "problem", problem: "full" };
const tooLarge: SaveState = {
  status: "problem",
  problem: "too-large",
  meters: 5_000,
};

describe("a tour's offline map in the list (FR-W9)", () => {
  it.each<[string, string, string, SaveState?, boolean?]>([
    ["no map", "Save map offline", ""],
    ["waiting", "Waiting to save…Cancel", "", { status: "waiting" }],
    ["saving", "Saving map… 40%Cancel", "", { status: "saving", percent: 40 }],
    ["saved", "Offline mapRemove", "Offline mapRemove", undefined, true],
    [
      "a refresh that failed",
      "Offline mapRemove",
      "Offline mapRemove",
      failed,
      true,
    ],
    ["failed", "Saving failed.Retry", "Saving failed.", failed],
    [
      "full",
      "Not enough space on this device.Retry",
      "Not enough space on this device.",
      full,
    ],
    [
      "too large",
      "This tour is too large to save its map.",
      "This tour is too large to save its map.",
      tooLarge,
    ],
  ])("%s", (_, online, offline, state, hasMap) => {
    maps.state = state;
    maps.tours = new Set(hasMap ? ["a"] : ["b"]);
    const { rerender } = render(line());
    expect(text()).toBe(online);
    if (state?.status === "waiting" || state?.status === "saving") return;
    connection.online = false;
    rerender(line());
    expect(text()).toBe(offline);
  });

  it("offers nothing until the device was asked", () => {
    maps.tours = undefined;
    render(line());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers saving again once a tour that was too large is shorter", () => {
    maps.state = tooLarge;
    render(line(4_000));
    expect(text()).toBe("Save map offline");
  });

  it("each button says which tour, and does its work", () => {
    const { rerender } = render(line());
    const press = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));
    press("Save map offline: Forest loop");
    expect(maps.save).toHaveBeenCalledTimes(1);
    maps.state = { status: "waiting" };
    rerender(line());
    press("Cancel saving the map of Forest loop");
    expect(maps.cancel).toHaveBeenCalledTimes(1);
    maps.state = failed;
    rerender(line());
    press("Retry saving the map of Forest loop");
    expect(maps.save).toHaveBeenCalledTimes(2);
    maps.tours = new Set(["a"]);
    rerender(line());
    press("Remove offline map of Forest loop");
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(maps.remove).toHaveBeenCalledTimes(1);
  });

  it("keeps the keyboard on its one button", () => {
    const { rerender } = render(line());
    const button = screen.getByRole("button");
    maps.state = { status: "saving", percent: 1 };
    rerender(line());
    maps.state = undefined;
    maps.tours = new Set(["a"]);
    rerender(line());
    expect(screen.getByRole("button")).toBe(button);
  });

  it("the second tap of a double tap does nothing", () => {
    render(line());
    fireEvent.click(screen.getByRole("button"), { detail: 1 });
    fireEvent.click(screen.getByRole("button"), { detail: 2 });
    expect(maps.save).toHaveBeenCalledTimes(1);
  });

  it("offline, removing asks first", () => {
    connection.online = false;
    maps.tours = new Set(["a"]);
    render(line());
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button"));
    expect(ask).toHaveBeenCalledWith(
      "Remove this offline map? Saving it again needs a connection.",
    );
    expect(onRemove).not.toHaveBeenCalled();
    expect(maps.remove).not.toHaveBeenCalled();
    ask.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole("button"));
    expect(maps.remove).toHaveBeenCalledTimes(1);
  });
});

it("a change of one tour's state reaches who listens, until they stop", () => {
  const states = createSaveStates();
  const listener = vi.fn();
  const stop = states.subscribe(listener);
  act(() => states.set("a", { status: "waiting" }));
  expect(states.get("a")).toEqual({ status: "waiting" });
  expect(states.get("b")).toBeUndefined();
  states.clear();
  expect(states.get("a")).toBeUndefined();
  expect(listener).toHaveBeenCalledTimes(2);
  stop();
  states.set("a");
  expect(listener).toHaveBeenCalledTimes(2);
});
