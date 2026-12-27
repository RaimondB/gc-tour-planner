// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type {
  ClusterCandidate,
  ClusterDiagnostics,
  PlanResult,
} from "@gctp/shared/tours";
import {
  NOTHING_PLANNED,
  planningStep,
  type PlanningState,
  type PlanningStep,
} from "./planning-session.js";

const after = (steps: PlanningStep[], from = NOTHING_PLANNED): PlanningState =>
  steps.reduce(planningStep, from);

const diagnostics = {} as ClusterDiagnostics;
const cluster = (clusterId: string, cacheIds: number[]) =>
  ({ clusterId, cacheIds }) as unknown as ClusterCandidate;
const PLAN = { orderedCacheIds: [3, 4] } as unknown as PlanResult;
const REPLAN = { orderedCacheIds: [3] } as unknown as PlanResult;
const A = { id: "a", name: "Tour A" };

const search = (request: number, key = "area 1"): PlanningStep => ({
  type: "searchStarted",
  request,
  key,
});
const found = (request: number, ids = ["c1", "c2"]): PlanningStep => ({
  type: "clustersFound",
  request,
  clusters: ids.map((id, i) => cluster(id, [i * 2 + 1, i * 2 + 2])),
  diagnostics,
});
const start = (request: number, target: typeof A | null = null) =>
  ({
    type: "planStarted",
    request,
    key: "settings 1",
    clusterId: "c2",
    target,
  }) satisfies PlanningStep;
const ready = (request: number, plan = PLAN): PlanningStep => ({
  type: "planReady",
  request,
  plan,
});

const PLANNED = after([search(1), found(1), start(2), ready(2)]);
const REPLANNED = after([start(1, A), ready(1)]);

describe("a search", () => {
  it("picks the first cluster and remembers what was searched", () => {
    const s = after([search(1), found(1)]);
    expect(s.found).toMatchObject({
      chosenClusterId: "c1",
      focusedClusterId: "c1",
      discoveredInputKey: "area 1",
      diagnostics,
    });
    expect(s.searching).toBeNull();
  });

  it("starts a new tour, with the start point that was picked", () => {
    const s = after(
      [{ type: "startPicked", point: [5, 52] }, search(3), found(3)],
      REPLANNED,
    );
    expect(s.unsaved).toEqual({
      plan: null,
      plannedKey: null,
      pickedStart: [5, 52],
      editingTour: null,
    });
  });

  it("keeps what is there until the answer, and when it fails", () => {
    const error = new Error("down");
    const waiting = after([search(3)], PLANNED);
    expect([waiting.found, waiting.unsaved]).toEqual([
      PLANNED.found,
      PLANNED.unsaved,
    ]);
    const s = after([{ type: "searchFailed", request: 3, error }], waiting);
    expect(s).toEqual({ ...PLANNED, searchError: error });
    for (const next of [
      search(4),
      start(4),
      { type: "tourOpening" },
    ] satisfies PlanningStep[])
      expect(after([next], s).searchError, next.type).toBeNull();
  });

  it("ignores the answer of a search that was followed by another", () => {
    const s = after([search(1), search(2, "area 2"), found(1, ["old"])]);
    expect(s.found.clusters).toBeNull();
    expect(after([found(2)], s).found.discoveredInputKey).toBe("area 2");
  });

  it.each<[string, PlanningStep]>([
    ["opened", { type: "tourOpening" }],
    ["planned", start(4)],
  ])("finds clusters but leaves a tour alone that was %s since", (_, step) => {
    const s = after([search(3), step, found(3, ["n1"])], PLANNED);
    expect(s.found.clusters!.map((c) => c.clusterId)).toEqual(["n1"]);
    expect(s.unsaved).toEqual(PLANNED.unsaved);
    expect(s.found.chosenClusterId).toBe("c2");
  });
});

describe("a plan", () => {
  it("belongs to the settings, cluster and tour of when it was asked for", () => {
    const s = after([
      search(1),
      found(1),
      start(2, A),
      { type: "clusterPicked", id: "c1" },
      ready(2),
    ]);
    expect(s.unsaved).toMatchObject({
      plan: PLAN,
      plannedKey: "settings 1",
      editingTour: A,
    });
    expect(s.found.chosenClusterId).toBe("c2");
  });

  it.each<[string, PlanningStep]>([
    ["a tour was opened", { type: "tourOpening" }],
    ["a newer plan was asked for", start(4)],
    ["a newer search was started", search(4)],
    ["everything was cleared", { type: "cleared" }],
    ["the account changed", { type: "reset" }],
  ])("is ignored when %s meanwhile", (_, step) => {
    const before = after([start(3, A), step], PLANNED);
    expect(after([ready(3, REPLAN)], before)).toBe(before);
    const failed: PlanningStep = {
      type: "planFailed",
      request: 3,
      error: new Error("late"),
      shown: PLAN,
    };
    expect(after([failed], before)).toBe(before);
  });

  it("that fails leaves the one before, and says why until something else", () => {
    const why = { error: new Error("Caches not found"), shown: PLAN };
    const s = after(
      [start(3), { type: "planFailed", request: 3, ...why }],
      PLANNED,
    );
    expect(s).toEqual({ ...PLANNED, failedPlan: why });
    const samePick: PlanningStep = { type: "clusterPicked", id: "c2" };
    expect(after([samePick], s).failedPlan).toEqual(why);
    for (const next of [
      start(4),
      search(4),
      { type: "clusterPicked", id: "c1" },
      { type: "tourOpening" },
    ] satisfies PlanningStep[])
      expect(after([next], s).failedPlan, next.type).toBeNull();
  });

  it("of a set picked by hand no longer failed once the set changes", () => {
    const failed = (clusterId: string) =>
      after([
        { type: "cachesSelected", ids: new Set([1, 2, 3]) },
        { ...start(1), clusterId },
        {
          type: "planFailed",
          request: 1,
          error: new Error("Too large"),
          shown: null,
        },
      ]);
    const smaller: PlanningStep = {
      type: "cachesSelected",
      ids: new Set([1, 2]),
    };
    expect(after([smaller], failed("manual")).failedPlan).toBeNull();
    // Why a cluster wasn't planned has nothing to do with the set.
    expect(after([smaller], failed("c1")).failedPlan).not.toBeNull();
  });
});

describe("the clusters", () => {
  it("another pick drops the plan, the same pick doesn't", () => {
    expect(after([{ type: "clusterPicked", id: "c2" }], PLANNED).unsaved).toBe(
      PLANNED.unsaved,
    );
    const s = after([{ type: "clusterPicked", id: "c1" }], REPLANNED);
    expect(s.unsaved).toMatchObject({
      plan: null,
      plannedKey: null,
      editingTour: A,
    });
  });

  it("a grown cluster is a new one to cover, the others are not", () => {
    const s = after(
      [{ type: "clusterGrown", id: "c1", cacheIds: [1, 2, 9] }],
      PLANNED,
    );
    expect(s.found.clusters![0]!.cacheIds).toEqual([1, 2, 9]);
    expect(s.found.clusters![1]).toBe(PLANNED.found.clusters![1]);
  });

  it("stay as up to date as they were when the circle moves by itself", () => {
    const covered = (from: string): PlanningStep => ({
      type: "searchAreaCovered",
      from,
      to: "area 3",
    });
    const key = (s: PlanningState) => s.found.discoveredInputKey;
    expect(key(after([covered("area 1")], PLANNED))).toBe("area 3");
    expect(key(after([covered("area 2")], PLANNED))).toBe("area 1");
    expect(key(after([covered("area 1")]))).toBeNull();
    // The same for the ones a search under way is about to find.
    expect(key(after([search(3), covered("area 1"), found(3)]))).toBe("area 3");
    expect(key(after([search(3), covered("area 2"), found(3)]))).toBe("area 1");
  });
});

describe("saved tours", () => {
  it("one that loads keeps the unsaved tour, one that opened replaces it", () => {
    const opening = after([{ type: "tourOpening" }], PLANNED);
    expect(opening.unsaved).toBe(PLANNED.unsaved);
    const s = after(
      [{ type: "startPicked", point: [5, 52] }, { type: "tourOpened" }],
      opening,
    );
    expect(s.unsaved.plan).toBeNull();
    // That start was for the tour before.
    expect(s.unsaved.pickedStart).toBeNull();
    expect(s.found.clusters).toBe(PLANNED.found.clusters);
    expect(s.found.chosenClusterId).toBeNull();
  });

  it.each<[string, PlanningState]>([
    ["a replan", REPLANNED],
    ["a replan under way", after([start(2, A)], REPLANNED)],
  ])("a rename and a delete reach the tour that %s saves over", (_, before) => {
    const target = (s: PlanningState) => [
      s.unsaved.editingTour,
      s.planning && s.planning.target,
    ];
    const both = (t: typeof A | null) => [t, before.planning && t];
    const renamed: PlanningStep = { type: "tourRenamed", id: "a", name: "New" };
    expect(target(after([renamed], before))).toEqual(
      both({ id: "a", name: "New" }),
    );
    const gone = after([{ type: "tourDeleted", id: "a" }], before);
    expect(target(gone)).toEqual(both(null));
    expect(gone.unsaved.plan).toBe(PLAN);
    const other = after([{ type: "tourDeleted", id: "b" }], before);
    expect(target(other)).toEqual(both(A));
  });

  it("searching elsewhere ends the change of a tour, unless it has a plan", () => {
    const moved: PlanningStep = { type: "searchAreaChanged" };
    expect(after([moved], REPLANNED)).toBe(REPLANNED);
    const s = after([{ type: "clusterPicked", id: "c1" }, moved], REPLANNED);
    expect(s.unsaved.editingTour).toBeNull();
  });
});

it("clearing keeps what was picked by hand; a reset keeps nothing", () => {
  const s = after(
    [
      { type: "cachesSelected", ids: new Set([7]) },
      { type: "startPicked", point: [5, 52] },
    ],
    PLANNED,
  );
  const cleared = after([{ type: "cleared" }], s);
  expect(cleared).toEqual({
    ...NOTHING_PLANNED,
    found: { ...NOTHING_PLANNED.found, selectedCacheIds: new Set([7]) },
    unsaved: { ...NOTHING_PLANNED.unsaved, pickedStart: [5, 52] },
  });
  expect(after([{ type: "reset" }], s)).toBe(NOTHING_PLANNED);
});
