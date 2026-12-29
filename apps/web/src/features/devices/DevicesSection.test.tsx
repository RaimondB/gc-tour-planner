// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DeviceList } from "@gctp/shared/devices";

import type * as ApiModule from "../../lib/api.js";

const listDevices = vi.fn<() => Promise<DeviceList>>();

vi.mock("../../lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  listDevices: () => listDevices(),
}));
vi.mock("../shell/ConnectivityProvider.js", () => ({ useOnline: () => true }));

const STORE_PAGE = "https://store.example/apps/1";
const PAIRED: DeviceList = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    name: "My watch",
    createdAt: "2026-12-01T10:00:00.000Z",
    lastUsedAt: null,
  },
];

// The link is read when the module loads, so each test loads a fresh copy.
async function show(url: string | undefined, devices: DeviceList = []) {
  vi.resetModules();
  vi.stubEnv("VITE_GARMIN_APP_URL", url);
  listDevices.mockResolvedValue(devices);
  const { DevicesSection } = await import("./DevicesSection.js");
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DevicesSection />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("DevicesSection: where to get the app (FR-D1.7)", () => {
  it("links to the store in a new tab, next to the pairing form", async () => {
    await show(STORE_PAGE);
    const link = screen.getByRole("link", {
      name: "Get it in the Connect IQ Store ↗",
    });
    expect(link.getAttribute("href")).toBe(STORE_PAGE);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.parentElement?.textContent).toBe(
      "No app on your device yet? Get it in the Connect IQ Store ↗ on your phone.",
    );
    expect(screen.queryByText(/approval/)).toBeNull();
    expect(screen.getByLabelText(/Code on the device/)).toBeTruthy();
  });

  it("keeps the link once a device is paired", async () => {
    await show(STORE_PAGE, PAIRED);
    expect(await screen.findByText("My watch")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Connect IQ Store/ })).toBeTruthy();
  });

  it("keeps saying that the app waits for approval once a device is paired", async () => {
    await show("soon", PAIRED);
    expect(await screen.findByText("My watch")).toBeTruthy();
    expect(screen.getByText(/waiting for Garmin's approval/)).toBeTruthy();
  });

  it.each([
    ["not set", undefined],
    ["empty", ""],
    ["blank", "  "],
  ])("doesn't mention the store when the link is %s", async (_, url) => {
    await show(url);
    expect(screen.getByLabelText(/Code on the device/)).toBeTruthy();
    expect(screen.queryByText(/No app on your device yet/)).toBeNull();
    expect(screen.queryByText(/approval/)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each(["soon", "Soon", " SOON "])(
    "says the app waits for approval when the setting is '%s', and still pairs",
    async (setting) => {
      await show(setting);
      expect(
        screen.getByText(
          "The app is waiting for Garmin's approval. The link appears here as soon as it's in the store.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/No app on your device yet/)).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.getByLabelText(/Code on the device/)).toBeTruthy();
    },
  );
});
