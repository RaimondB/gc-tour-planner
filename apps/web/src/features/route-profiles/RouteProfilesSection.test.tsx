// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouteProfileSettings } from "@gctp/shared/route-profiles";

vi.mock("../shell/ConnectivityProvider.js", () => ({ useOnline: () => true }));

const updateRouteProfile = vi.fn();
vi.mock("../../lib/api.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listRouteProfiles: () =>
    Promise.resolve([
      {
        id: "11111111-1111-4111-8111-111111111111",
        ownerId: "22222222-2222-4222-8222-222222222222",
        name: "My profile",
        description: null,
        settings: RouteProfileSettings.parse({}),
      },
    ]),
  updateRouteProfile: (id: string, value: unknown) =>
    updateRouteProfile(id, value),
}));

import { RouteProfilesSection } from "./RouteProfilesSection.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  updateRouteProfile.mockReset();
});

async function openEditor() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouteProfilesSection />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "More filters" }));
  return screen.getByRole("checkbox", {
    name: "Skip caches already in my tours",
  }) as HTMLInputElement;
}

describe("RouteProfilesSection editor", () => {
  it("changes a setting and saves it without crashing", async () => {
    updateRouteProfile.mockResolvedValue({});
    const skip = await openEditor();
    const before = skip.checked;
    fireEvent.click(skip);
    expect(skip.checked).toBe(!before);

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateRouteProfile).toHaveBeenCalledOnce());
    expect(
      updateRouteProfile.mock.calls[0]![1].settings.filters
        .excludeSavedTourCaches,
    ).toBe(!before);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull(),
    );
  });

  it("closes without a change", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });
});
