// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouteProfileSettings } from "@gctp/shared/route-profiles";

vi.mock("../shell/ConnectivityProvider.js", () => ({ useOnline: () => true }));

const PROFILES = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    ownerId: "22222222-2222-4222-8222-222222222222",
    name: "My profile",
    description: null,
    settings: RouteProfileSettings.parse({}),
  },
];
const updateRouteProfile = vi.fn();
vi.mock("../../lib/api.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listRouteProfiles: () => Promise.resolve(PROFILES),
  updateRouteProfile: (id: string, value: unknown) =>
    updateRouteProfile(id, value),
}));

import {
  ROUTE_PROFILES_KEY,
  RouteProfilesSection,
} from "./RouteProfilesSection.js";

// The default second is too short when the machine is busy.
configure({ asyncUtilTimeout: 4000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  updateRouteProfile.mockReset();
});

function openEditor() {
  // The list is there from the start: these tests are about the editor.
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  client.setQueryData(ROUTE_PROFILES_KEY, PROFILES);
  render(
    <QueryClientProvider client={client}>
      <RouteProfilesSection />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "More filters" }));
  return screen.getByRole("checkbox", {
    name: "Skip caches already in my tours",
  }) as HTMLInputElement;
}

describe("RouteProfilesSection editor", () => {
  it("switches a setting off and saves it without crashing", async () => {
    updateRouteProfile.mockResolvedValue({});
    const skip = openEditor();
    expect(skip.checked).toBe(true);
    fireEvent.click(skip);
    expect(skip.checked).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateRouteProfile).toHaveBeenCalledOnce());
    expect(
      updateRouteProfile.mock.calls[0]![1].settings.filters
        .excludeSavedTourCaches,
    ).toBe(false);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull(),
    );
  });

  it.each(["Cancel", "Close"])(
    "closes without a question after no change (%s)",
    (button) => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      openEditor();
      fireEvent.click(screen.getByRole("button", { name: button }));
      expect(confirm).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    },
  );

  it("asks before it discards a change", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const skip = openEditor();
    fireEvent.click(skip);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      "Discard your changes to this profile?",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(skip.isConnected).toBe(true);
    expect(skip.checked).toBe(false);

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(updateRouteProfile).not.toHaveBeenCalled();
  });
});
