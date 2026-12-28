// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import type { JSX, ReactNode } from "react";
import type * as ApiModule from "../../lib/api.js";
import { tourWalksKey, TOURS_KEY } from "../../lib/refresh.js";

/** What the server has. */
let walks = ["Sunday walk"];
vi.mock("../../lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  fetchPrivacyStatus: async () => ({
    policyVersion: "1",
    consents: [
      {
        purpose: "walks",
        granted: walks.length > 0,
        grantedAt: null,
        policyVersion: "1",
      },
    ],
  }),
  withdrawConsent: async () => {
    walks = [];
  },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../shell/ConnectivityProvider.js", () => ({ useOnline: () => true }));
vi.mock("../auth/AuthProvider.js", () => ({
  useAuth: () => ({ user: { id: "anna", email: "anna@example.test" } }),
}));

const { PrivacySection } = await import("./PrivacySection.js");

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** What the app loaded before: the walks of a tour, and the list of tours. */
function Loaded(): JSX.Element {
  const load = { queryFn: async () => walks.length, staleTime: Infinity };
  const ofTour = useQuery({ ...load, queryKey: tourWalksKey("t1") });
  const list = useQuery({ ...load, queryKey: TOURS_KEY });
  return <p>{`Tour: ${ofTour.data} walks, list: ${list.data} walks`}</p>;
}

it("withdrawing the consent for walks takes the deleted walks off every screen", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PrivacySection />
      <Loaded />
    </QueryClientProvider>,
  );
  await screen.findByText("Tour: 1 walks, list: 1 walks");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(await screen.findByRole("button", { name: "Withdraw" }));
  expect(await screen.findByText("Tour: 0 walks, list: 0 walks")).toBeTruthy();
});
