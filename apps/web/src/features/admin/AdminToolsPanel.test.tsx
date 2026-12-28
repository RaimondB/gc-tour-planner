// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import type { ComponentProps, JSX } from "react";
import type * as ApiModule from "../../lib/api.js";
import { CACHES_KEY } from "../../lib/refresh.js";

/** The job in the background: the server fills the ids in while it runs. */
let phase: "fetching" | "done";
vi.mock("../../lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  backfillAdventureLabIds: async () => ({ jobId: "job" }),
  getAdventureLabSyncStatus: async () => ({ phase }),
}));
vi.mock("../planning/PlannerSidebar.js", () => ({
  ClusterLabPanel: () => null,
  DebugOverlaysPanel: () => null,
}));
vi.mock("./AdminPrecomputePanel.js", () => ({
  AdminPrecomputePanel: () => null,
}));
vi.mock("./AdminRegionRequestsPanel.js", () => ({
  AdminRegionRequestsPanel: () => null,
}));
vi.mock("../location/LocationProvider.js", () => ({
  useLocation: () => ({ simulated: false }),
}));

const { AdminToolsPanel } = await import("./AdminToolsPanel.js");
const { AlJobFollower } = await import("../data/use-al-job.js");

beforeEach(() => {
  phase = "fetching";
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Caches(): JSX.Element {
  const caches = useQuery({
    queryKey: CACHES_KEY,
    queryFn: async () => (phase === "done" ? "with ids" : "without ids"),
    staleTime: Infinity,
  });
  return <p>{`Stages ${caches.data}`}</p>;
}

it("the map shows the filled in adventure ids once the job is done, also with the panel closed", async () => {
  const qc = new QueryClient();
  const page = (open: boolean) => (
    <QueryClientProvider client={qc}>
      <AdminToolsPanel
        {...({ open, onClose: () => {} } as ComponentProps<
          typeof AdminToolsPanel
        >)}
      />
      <Caches />
      <AlJobFollower />
    </QueryClientProvider>
  );
  const { rerender } = render(page(true));
  await screen.findByText("Stages without ids");
  fireEvent.click(screen.getByText("Backfill adventure ids"));
  await screen.findByText(/enqueued — watch it in/);
  rerender(page(false));
  await act(() => vi.advanceTimersByTimeAsync(3_000));
  expect(screen.getByText("Stages without ids")).toBeTruthy();

  phase = "done";
  await act(() => vi.advanceTimersByTimeAsync(3_000));
  expect(screen.getByText("Stages with ids")).toBeTruthy();
});
