// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { GarminConnection } from "@gctp/shared/garmin";

import type * as ApiModule from "../../lib/api.js";
import { tourKey } from "../../lib/refresh.js";

const fetchConnection = vi.fn<() => Promise<GarminConnection>>();
const connect = vi.fn();
const grant = vi.fn();
const syncNow = vi.fn();
let walksConsent = false;

vi.mock("../../lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  fetchGarminConnection: () => fetchConnection(),
  connectGarmin: (...a: unknown[]) => connect(...a),
  grantConsent: (...a: unknown[]) => grant(...a),
  syncGarminNow: () => syncNow(),
  fetchPrivacyStatus: () =>
    Promise.resolve({
      policyVersion: "2026-12-14",
      consents: [
        {
          purpose: "walks",
          granted: walksConsent,
          grantedAt: null,
          policyVersion: null,
        },
      ],
    }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => children,
}));
vi.mock("../shell/ConnectivityProvider.js", () => ({ useOnline: () => true }));

const { ApiError } = await import("../../lib/api.js");
const { GarminSection } = await import("./GarminSection.js");
const { expiryReminder, garminErrorMessage, syncResultMessage } = await import(
  "./garmin-format.js"
);

const OFF: GarminConnection = {
  available: false,
  connected: false,
  expiresAt: null,
  expired: false,
  problem: null,
  lastSyncAt: null,
  importedWalks: 0,
};
const NOT_CONNECTED: GarminConnection = { ...OFF, available: true };
const CONNECTED: GarminConnection = {
  ...NOT_CONNECTED,
  connected: true,
  expiresAt: "2027-12-14T10:00:00.000Z",
  lastSyncAt: "2026-12-14T10:00:00.000Z",
  importedWalks: 3,
};
const KEY = "k".repeat(40);

function renderSection(beside?: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <GarminSection />
      {beside}
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  walksConsent = false;
  fetchConnection.mockReset();
  connect.mockReset();
  grant.mockReset().mockResolvedValue([]);
  syncNow.mockReset();
});
afterEach(cleanup);

describe("GarminSection", () => {
  it("is hidden when the server has no Garmin sync service", async () => {
    fetchConnection.mockResolvedValue(OFF);
    const { container } = renderSection();
    await waitFor(() => expect(fetchConnection).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("asks for the walks consent before connecting, then sends the key", async () => {
    fetchConnection.mockResolvedValue(NOT_CONNECTED);
    connect.mockResolvedValue(CONNECTED);
    renderSection();

    fireEvent.change(await screen.findByLabelText("Personal API key"), {
      target: { value: KEY },
    });
    fireEvent.change(screen.getByLabelText("Key lifetime"), {
      target: { value: "90" },
    });
    const submit = screen.getByRole("button", { name: "Connect Garmin" });
    expect(submit).toHaveProperty("disabled", true);

    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(submit);

    await screen.findByText(/^Connected\. GCTP now looks/);
    expect(grant).toHaveBeenCalledWith("walks");
    expect(connect).toHaveBeenCalledWith({ key: KEY, lifetimeDays: 90 });
    expect(screen.getByText("Walks imported: 3")).toBeTruthy();
    expect(screen.queryByLabelText("Personal API key")).toBeNull();
  });

  it("explains a key Garmin refused", async () => {
    walksConsent = true;
    fetchConnection.mockResolvedValue(NOT_CONNECTED);
    connect.mockRejectedValue(
      new ApiError(422, "/garmin/connection", '{"code":"key_rejected"}'),
    );
    renderSection();

    fireEvent.change(await screen.findByLabelText("Personal API key"), {
      target: { value: KEY },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Connect Garmin" }),
      ).toHaveProperty("disabled", false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Connect Garmin" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /didn't accept this key/,
    );
    expect(grant).not.toHaveBeenCalled();
  });

  it("syncs on demand and reports what came in", async () => {
    fetchConnection.mockResolvedValue(CONNECTED);
    syncNow.mockResolvedValue({ imported: 2, ignored: 1, problem: null });
    renderSection();

    fireEvent.click(await screen.findByRole("button", { name: "Sync now" }));
    expect(await screen.findByText("2 new walks imported.")).toBeTruthy();
  });

  it("an opened tour shows a walk that came in", async () => {
    fetchConnection.mockResolvedValue(CONNECTED);
    let walks = 0;
    syncNow.mockImplementation(async () => {
      walks = 1;
      return { imported: 1, ignored: 0, problem: null };
    });
    const OpenTour = () => {
      const tour = useQuery({
        queryKey: tourKey("t1"),
        queryFn: async () => ({ walks }),
        staleTime: Infinity,
      });
      return <p>{`Walks of the tour: ${tour.data?.walks}`}</p>;
    };
    renderSection(<OpenTour />);
    await screen.findByText("Walks of the tour: 0");
    fireEvent.click(await screen.findByRole("button", { name: "Sync now" }));
    expect(await screen.findByText("Walks of the tour: 1")).toBeTruthy();
  });
});

describe("garmin-format", () => {
  const now = new Date("2026-12-14T12:00:00Z");

  it("reminds only in the last week before expiry", () => {
    const at = (days: number) => ({
      expired: false,
      expiresAt: new Date(now.getTime() + days * 86_400_000).toISOString(),
    });
    expect(expiryReminder(at(30), now)).toBeNull();
    expect(expiryReminder(at(7), now)).toMatch(/in 7 days/);
    expect(expiryReminder(at(1), now)).toMatch(/tomorrow/);
    expect(expiryReminder({ ...at(1), expired: true }, now)).toBeNull();
  });

  it("words sync results and errors", () => {
    expect(syncResultMessage({ imported: 0, ignored: 2, problem: null })).toBe(
      "No new walks.",
    );
    expect(
      syncResultMessage({ imported: 0, ignored: 0, problem: "key_expired" }),
    ).toMatch(/expired/);
    expect(garminErrorMessage(new ApiError(502, "/garmin/sync", "{}"))).toMatch(
      /isn't answering/,
    );
    expect(garminErrorMessage(new ApiError(503, "/garmin/sync", ""))).toMatch(
      /unavailable/,
    );
  });
});
