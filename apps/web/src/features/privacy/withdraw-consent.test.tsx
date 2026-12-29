// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import type { JSX, ReactNode } from "react";
import type * as ApiModule from "../../lib/api.js";
import type { SavedTourDetail } from "@gctp/shared/tours";
import { setCurrentAccount } from "../../lib/account-storage.js";
import { fakeCacheStorage } from "../../lib/fake-cache-storage.js";
import { fakeIndexedDb } from "../../lib/fake-indexed-db.js";
import { tourWalksKey, TOURS_KEY } from "../../lib/refresh.js";
import {
  stopWhenRemoved,
  storeMap,
  toursWithMap,
} from "../../lib/saved-map-store.js";
import { cacheTourDetail, readCachedTourDetail } from "../../lib/tour-cache.js";

/** What the server has. */
let walks: string[];
beforeEach(() => {
  walks = ["Sunday walk"];
  setCurrentAccount("anna");
  // In every test: the store of tours keeps the first database it opened.
  const { factory, keyRange } = fakeIndexedDb();
  vi.stubGlobal("indexedDB", factory);
  vi.stubGlobal("IDBKeyRange", keyRange);
});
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
  setCurrentAccount(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

it("and the tours made from them out of this browser's offline copies, but no other tour", async () => {
  const { storage } = fakeCacheStorage(window.location.origin);
  vi.stubGlobal("caches", storage);
  const planned = { id: "p", origin: "planned" } as SavedTourDetail;
  const walked = { id: "w", origin: "adhoc" } as SavedTourDetail;
  await cacheTourDetail(planned);
  await cacheTourDetail(walked);
  const area = { minLng: 5, minLat: 52, maxLng: 6, maxLat: 53 };
  const refreshing = { p: new AbortController(), w: new AbortController() };
  for (const id of ["p", "w"] as const) {
    const info = { savedAt: "", bytes: 1, area };
    const { signal } = refreshing[id];
    await storeMap("anna", id, info, new Map(), signal);
    stopWhenRemoved("anna", id, refreshing[id]);
  }
  // As the service worker stores them.
  const answers = await storage.open("saved-tours");
  const put = (path: string, body: unknown) =>
    answers.put(
      `/api/tours${path}?account=anna`,
      new Response(JSON.stringify(body)),
    );
  await put("", [planned, walked]);
  for (const tour of [planned, walked]) {
    await put(`/${tour.id}`, tour);
    await put(`/${tour.id}/preview`, "image");
  }

  render(
    <QueryClientProvider client={new QueryClient()}>
      <PrivacySection />
    </QueryClientProvider>,
  );
  vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(await screen.findByRole("button", { name: "Withdraw" }));

  await screen.findByText(/^Not given/);
  expect(await readCachedTourDetail("w")).toBeNull();
  expect(await readCachedTourDetail("p")).toEqual(planned);
  expect(await toursWithMap("anna")).toEqual(["p"]);
  expect(refreshing.w.signal.aborted).toBe(true);
  expect(refreshing.p.signal.aborted).toBe(false);
  const left = (await answers.keys()).map((r) => new URL(r.url).pathname);
  expect(left.sort()).toEqual([
    "/api/tours",
    "/api/tours/p",
    "/api/tours/p/preview",
  ]);
  const list = await answers.match("/api/tours?account=anna");
  expect(await list!.json()).toEqual([planned]);
});
