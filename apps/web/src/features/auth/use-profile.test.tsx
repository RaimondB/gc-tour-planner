// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { setCurrentAccount } from "../../lib/account-storage.js";

const fetchProfile = vi.fn();
vi.mock("../../lib/api.js", () => ({ fetchProfile: () => fetchProfile() }));
let online = true;
vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => online,
}));
vi.mock("./AuthProvider.js", () => ({
  useAuth: () => ({ user: { id: "anna" } }),
}));
const { askFoundSource, PROFILE_KEY, useFoundSource } = await import(
  "./use-profile.js"
);

/** The app opens: nothing in memory. */
function openApp() {
  cleanup();
  const client = new QueryClient();
  return renderHook(() => useFoundSource(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  }).result;
}

beforeEach(() => {
  localStorage.clear();
  setCurrentAccount("anna");
  online = true;
  fetchProfile.mockReset().mockResolvedValue({ foundSource: "official" });
});
afterEach(cleanup);

it("still counts official finds only after a restart offline (ADR-0057)", async () => {
  const first = openApp();
  await waitFor(() => expect(first.current).toBe("official"));
  online = false;
  expect(openApp().current).toBe("official");
  expect(fetchProfile).toHaveBeenCalledTimes(1);
});

it("asks the server, also when the choice was loaded a moment ago", async () => {
  // As in the app: what is loaded counts as fresh for a while.
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 30_000 } },
  });
  client.setQueryData(PROFILE_KEY, { foundSource: "gctp" });
  expect(await askFoundSource(client)).toBe("official");
  expect(client.getQueryData(PROFILE_KEY)).toEqual({ foundSource: "official" });
});

it("is not another account's choice", async () => {
  const first = openApp();
  await waitFor(() => expect(first.current).toBe("official"));
  setCurrentAccount("ben");
  online = false;
  expect(openApp().current).toBe("gctp");
});
