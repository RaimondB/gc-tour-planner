// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => children,
}));
vi.mock("./CoverageMap.js", () => ({ default: () => null }));

const STORE_PAGE = "https://store.example/apps/1";

// The link is read when the module loads, so each test loads a fresh copy.
async function garminCard(url: string | undefined): Promise<HTMLElement> {
  vi.resetModules();
  vi.stubEnv("VITE_GARMIN_APP_URL", url);
  const { LandingPage } = await import("./LandingPage.js");
  render(<LandingPage />);
  return screen
    .getByRole("heading", { name: "Tours on your Garmin" })
    .closest("li")!;
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("LandingPage: where to get the Garmin app (FR-D1.7)", () => {
  it("links to the store in a new tab, only in the Garmin card", async () => {
    const card = await garminCard(STORE_PAGE);
    const link = within(card).getByRole("link", {
      name: "Get the app in the Connect IQ Store ↗",
    });
    expect(link.getAttribute("href")).toBe(STORE_PAGE);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(screen.getAllByRole("link", { name: /Connect IQ/ })).toHaveLength(1);
    expect(screen.queryByText(/approval/)).toBeNull();
  });

  it.each([
    ["not set", undefined],
    ["empty", ""],
    ["blank", "  "],
  ])("doesn't mention the store when the link is %s", async (_, url) => {
    const card = await garminCard(url);
    expect(within(card).queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Connect IQ/)).toBeNull();
    expect(screen.queryByText(/approval/)).toBeNull();
  });

  it.each(["soon", "Soon", " SOON "])(
    "says in the Garmin card that the app waits for approval when the setting is '%s'",
    async (setting) => {
      const card = await garminCard(setting);
      expect(
        within(card).getByText(
          "The app is waiting for Garmin's approval. The link appears here as soon as it's in the store.",
        ),
      ).toBeTruthy();
      expect(within(card).queryByRole("link")).toBeNull();
      expect(screen.getAllByText(/approval/)).toHaveLength(1);
    },
  );
});
