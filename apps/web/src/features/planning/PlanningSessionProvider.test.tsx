// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment jsdom

/**
 * The planning session ends with the account, under the real sign-in code.
 * What it does on the map is in `App.planning.test.tsx`.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ClusterCandidate, PlanResult } from "@gctp/shared/tours";
import type * as ApiModule from "../../lib/api.js";
import { fakeCacheStorage } from "../../lib/fake-cache-storage.js";
import {
  AuthProvider,
  useAuth,
  type AuthContextValue,
} from "../auth/AuthProvider.js";
import { FindsProvider } from "../finds/FindsProvider.js";
import { TourSessionProvider } from "../tours/TourSessionProvider.js";
import type { DiscoverRequest, PlanRequest } from "./plan-request.js";
import {
  PlanningSessionProvider,
  usePlanningSession,
} from "./PlanningSessionProvider.js";

vi.mock("../shell/ConnectivityProvider.js", () => ({
  useOnline: () => true,
  useTimesBack: () => 0,
}));
let answerPlan: () => Promise<PlanResult>;
vi.mock("../../lib/api.js", async (orig) => ({
  ...(await orig<typeof ApiModule>()),
  discoverClusters: async () => FOUND,
  planLoop: () => answerPlan(),
}));

const user = (id: string) => ({
  id,
  email: `${id}@example.test`,
  displayName: id,
  isAdmin: false,
});
const ANNA = user("11111111-1111-4111-8111-111111111111");
const BEN = user("22222222-2222-4222-8222-222222222222");
const PLAN = { orderedCacheIds: [1, 2] } as unknown as PlanResult;
const FOUND = {
  candidates: [{ clusterId: "c1", cacheIds: [1, 2] } as ClusterCandidate],
  diagnostics: null,
};
const SEARCH: DiscoverRequest = {
  key: "area",
  input: {} as DiscoverRequest["input"],
};
const PLAN_C1: PlanRequest = {
  clusterId: "c1",
  key: "settings",
  input: {} as PlanRequest["input"],
};

let session: typeof ANNA | null;
let auth: AuthContextValue;
let planning: ReturnType<typeof usePlanningSession>;
function Probe() {
  auth = useAuth();
  planning = usePlanningSession();
  return null;
}

beforeEach(() => {
  localStorage.clear();
  session = ANNA;
  answerPlan = async () => PLAN;
  vi.stubGlobal("caches", fakeCacheStorage().caches);
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.startsWith("/api/auth/me"))
      return session
        ? Response.json(session)
        : Response.json({ message: "no session" }, { status: 401 });
    if (url === "/api/auth/logout") {
      session = null;
      return new Response(null, { status: 204 });
    }
    if (url === "/api/auth/login") {
      session = BEN;
      return Response.json(BEN);
    }
    return Response.json({ message: `not faked: ${url}` }, { status: 500 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function annaHasPlanned(): Promise<void> {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <FindsProvider>
          <TourSessionProvider>
            <PlanningSessionProvider>
              <Probe />
            </PlanningSessionProvider>
          </TourSessionProvider>
        </FindsProvider>
      </AuthProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(auth.user?.id).toBe(ANNA.id));
  await act(() => planning.discover(SEARCH));
  await act(() => planning.plan(PLAN_C1));
  act(() => {
    planning.pickStart([5, 52]);
    planning.selectCaches(new Set([1]));
  });
  expect(planning.clusters).toHaveLength(1);
  expect(planning.unsavedPlan).toEqual(PLAN);
}

const expectNothing = () =>
  expect({
    clusters: planning.clusters,
    chosen: planning.chosenClusterId,
    selected: planning.selectedCacheIds.size,
    plan: planning.unsavedPlan,
    start: planning.pickedStart,
    target: planning.editingTour,
    busy: planning.planning || planning.searching,
    error: planning.planError,
  }).toEqual({
    clusters: null,
    chosen: null,
    selected: 0,
    plan: null,
    start: null,
    target: null,
    busy: false,
    error: null,
  });

it.each<[string, () => Promise<void>]>([
  ["a sign-out", () => auth.logout()],
  [
    "the end of the session",
    async () => {
      session = null;
      await auth.sessionEnded();
    },
  ],
])("ends at %s, also for a plan still under way", async (_, end) => {
  await annaHasPlanned();
  let answer = (_: PlanResult) => {};
  answerPlan = () => new Promise((resolve) => (answer = resolve));
  let replan!: Promise<void>;
  act(() => void (replan = planning.plan(PLAN_C1)));
  expect(planning.planning).toBe(true);

  await act(end);
  await waitFor(() => expect(auth.status).toBe("unauthenticated"));
  expectNothing();

  await act(() => auth.login({ email: BEN.email, password: "x" }));
  await waitFor(() => expect(auth.user?.id).toBe(BEN.id));
  await act(async () => {
    answer(PLAN);
    await replan;
  });
  expectNothing();
  expect(planning.activeStep).toBe("caches");
});

it("stays when a check of the session fails", async () => {
  await annaHasPlanned();
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
  await act(async () => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: "gctp:auth:last-user" }),
    );
  });
  expect(auth.user?.id).toBe(ANNA.id);
  expect(planning.unsavedPlan).toEqual(PLAN);
});
