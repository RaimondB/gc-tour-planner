// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { HIGHLIGHTS } from "./landing-texts.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => children,
}));
vi.mock("./CoverageMap.js", () => ({ default: () => null }));

const STORE_PAGE = "https://store.example/apps/1";

// The link is read when the module loads, so each test loads a fresh copy.
async function show(garminUrl?: string): Promise<void> {
  vi.resetModules();
  vi.stubEnv("VITE_GARMIN_APP_URL", garminUrl);
  const { LandingPage } = await import("./LandingPage.js");
  render(<LandingPage />);
}

const garmin = () => document.getElementById("garmin");

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("LandingPage: the Garmin app (FR-D1.7)", () => {
  it("links to the store in a new tab once the app is there", async () => {
    await show(STORE_PAGE);
    const section = within(garmin()!);
    expect(
      section.getByRole("heading", { name: "Your tours on your Garmin" }),
    ).toBeTruthy();
    const link = section.getByRole("link", {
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
  ])("has no Garmin section when the link is %s", async (_, url) => {
    await show(url);
    expect(garmin()).toBeNull();
    expect(screen.queryByText(/Connect IQ/)).toBeNull();
    expect(screen.queryByText(/approval/)).toBeNull();
  });

  it.each(["soon", "Soon", " SOON "])(
    "says that the app is coming and waits for approval when the setting is '%s'",
    async (setting) => {
      await show(setting);
      const section = within(garmin()!);
      expect(
        section.getByRole("heading", {
          name: "Coming soon: your tours on your Garmin",
        }),
      ).toBeTruthy();
      expect(
        section.getByText(
          "The app is waiting for Garmin's approval. The link appears here as soon as it's in the store.",
        ),
      ).toBeTruthy();
      expect(section.queryByRole("link")).toBeNull();
      expect(screen.getAllByText(/approval/)).toHaveLength(1);
    },
  );
});

describe("LandingPage: short enough to read", () => {
  const words = (text: string) => text.trim().split(/\s+/).length;

  it.each(HIGHLIGHTS)("“$title” keeps to the limits", ({ title, text }) => {
    expect(words(title)).toBeLessThanOrEqual(6);
    expect(words(text)).toBeLessThanOrEqual(25);
  });
});

describe("LandingPage: structure", () => {
  it("has one main heading, and a description for each picture", async () => {
    await show(STORE_PAGE);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    // No role "img" for a picture without a description.
    const pictures = document.querySelectorAll("img");
    expect(pictures).toHaveLength(8);
    for (const picture of pictures) {
      expect(picture.alt).not.toBe("");
      // The browser keeps the room free from these.
      expect(picture.width).toBeGreaterThan(0);
      expect(picture.height).toBeGreaterThan(0);
    }
  });
});
