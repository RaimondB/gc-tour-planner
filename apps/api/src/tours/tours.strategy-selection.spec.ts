// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { ServiceUnavailableException } from "@nestjs/common";
import type { Caches, Routing, Tours } from "@gctp/shared";
import type { ConfigService } from "@nestjs/config";
import type { CachesRepository } from "../caches/caches.repository.js";
import type { RoutingService } from "../routing/routing.service.js";
import { ToursService } from "./tours.service.js";

/** Minimal CacheDTO-ish stub — only the fields planLoop selection reads. */
function cache(
  id: number,
  type: string,
  adventureId: string | null = null,
  found = false,
): Caches.CacheDTO {
  return {
    id,
    type,
    adventureId,
    foundByMe: found,
    location: { type: "Point", coordinates: [5, 52] },
  } as unknown as Caches.CacheDTO;
}

const ownerId = "o1";
// A minimal but schema-VALID PlanResult: ToursService.planLoop now re-validates
// every result through `Tours.PlanResult.parse` (the finite-numbers guard), so a
// bare `{ orderedCacheIds: [] }` stub would be rejected before the assertions run.
const PLAN: Tours.PlanResult = {
  orderedCacheIds: [],
  droppedCacheIds: [],
  droppedCaches: [],
  polyline: {
    type: "LineString",
    coordinates: [
      [0, 0],
      [1, 1],
    ],
  },
  totals: { meters: 0, seconds: 0, visitMinutes: 0 },
  parking: {
    type: "osrm-nearest",
    point: { type: "Point", coordinates: [0, 0] },
    reason: "stub",
    fallback: false,
  },
  scoreBreakdown: {},
  legs: [],
};

/**
 * Fully-connected (or custom) walking matrix over the requested ids. Default
 * 100 m everywhere → everything links. A test can pass `unreachableIds` to
 * strand specific stages (no edge to anything).
 */
function makeMatrix(
  ids: readonly number[],
  unreachable: ReadonlySet<number>,
): Routing.Matrix {
  const list = [...ids];
  return {
    profile: "foot",
    cacheIds: list,
    legs: list.map((a) =>
      list.map((b) =>
        a === b
          ? { meters: 0, seconds: 0 }
          : unreachable.has(a) || unreachable.has(b)
            ? null
            : { meters: 100, seconds: 100 },
      ),
    ),
  };
}

function makeService(opts: {
  mode?: string;
  rows: Caches.CacheDTO[];
  stages?: Caches.CacheDTO[];
  solverThrows?: unknown;
  unreachableIds?: number[];
}) {
  const greedy = {
    planLoop: vi.fn().mockResolvedValue(PLAN),
  } as unknown as Tours.TourPlannerStrategy;
  const solver = {
    planLoop: opts.solverThrows
      ? vi.fn().mockRejectedValue(opts.solverThrows)
      : vi.fn().mockResolvedValue(PLAN),
  } as unknown as Tours.TourPlannerStrategy;
  const config = {
    get: vi.fn().mockReturnValue(opts.mode),
  } as unknown as ConfigService;
  const cachesRepo = {
    findByIds: vi.fn(async (_ownerId: string, ids: readonly number[]) =>
      opts.rows.filter((c) => ids.includes(c.id)),
    ),
    findAdventureStages: vi.fn(
      async (_ownerId: string, adventureIds: readonly string[]) =>
        (opts.stages ?? opts.rows).filter((c) =>
          adventureIds.includes(c.adventureId!),
        ),
    ),
  } as unknown as CachesRepository;
  const unreachable = new Set(opts.unreachableIds ?? []);
  const routing = {
    getMatrix: vi
      .fn()
      .mockImplementation(async (_ownerId: string, ids: number[]) =>
        makeMatrix(ids, unreachable),
      ),
  } as unknown as RoutingService;
  // Place-label resolution is best-effort; stub it to "no match" so the
  // strategy-selection assertions don't depend on OSM place data.
  const places = {
    resolvePlaceLabel: vi.fn().mockResolvedValue(null),
  } as unknown as import("../osm/places.repository.js").PlacesRepository;

  const svc = new ToursService(
    null as never, // planner (legacy single binding, unused by planLoop)
    greedy,
    solver,
    config,
    null as never, // caches (CachesService)
    cachesRepo,
    null as never, // cacheLanduse
    routing,
    null as never, // routingRepo
    null as never, // osrm
    null as never, // osrmVersion
    null as never, // adventureLab
    places,
  );
  return { svc, greedy, solver, routing };
}

const input: Tours.PlanLoopInput = {
  cacheIds: [1, 2],
  maxLinkMeters: 1500,
  completeAdventuresOnly: true,
} as unknown as Tours.PlanLoopInput;

describe("ToursService.planLoop — strategy selection", () => {
  it("auto: cache-only cluster uses the greedy planner", async () => {
    const { svc, greedy, solver } = makeService({
      mode: "auto",
      rows: [cache(1, "traditional"), cache(2, "traditional")],
    });
    await svc.planLoop(ownerId, input);
    expect(greedy.planLoop).toHaveBeenCalledOnce();
    expect(solver.planLoop).not.toHaveBeenCalled();
  });

  it("auto: an Adventure Lab in the cluster routes to the solver", async () => {
    const { svc, greedy, solver } = makeService({
      mode: "auto",
      rows: [cache(1, "Adventure Lab", "A1"), cache(2, "traditional")],
      stages: [
        cache(1, "Adventure Lab", "A1"),
        cache(3, "Adventure Lab", "A1"),
      ],
    });
    await svc.planLoop(ownerId, input);
    expect(solver.planLoop).toHaveBeenCalledOnce();
    expect(greedy.planLoop).not.toHaveBeenCalled();
  });

  it("greedy override: never calls the solver, and gets the same lab whole", async () => {
    const { svc, greedy, solver } = makeService({
      mode: "greedy",
      rows: [cache(1, "Adventure Lab", "A1"), cache(2, "traditional")],
      stages: [
        cache(1, "Adventure Lab", "A1"),
        cache(3, "Adventure Lab", "A1"),
      ],
    });
    await svc.planLoop(ownerId, input);
    expect(greedy.planLoop).toHaveBeenCalledExactlyOnceWith(
      ownerId,
      expect.objectContaining({ cacheIds: [1, 2, 3] }),
    );
    expect(solver.planLoop).not.toHaveBeenCalled();
  });

  it("looks no distances up for a small set without a lab", async () => {
    const { svc, routing } = makeService({
      rows: [cache(1, "traditional"), cache(2, "traditional")],
    });
    await svc.planLoop(ownerId, input);
    expect(routing.getMatrix).not.toHaveBeenCalled();
  });

  it("falls back to greedy when the solver is unavailable", async () => {
    const { svc, greedy, solver } = makeService({
      mode: "solver",
      rows: [cache(1, "Adventure Lab", "A1"), cache(2, "traditional")],
      solverThrows: new ServiceUnavailableException("solver down"),
    });
    const res = await svc.planLoop(ownerId, input);
    expect(solver.planLoop).toHaveBeenCalledOnce();
    expect(greedy.planLoop).toHaveBeenCalledOnce();
    // The guard returns a re-parsed copy, so compare by value, not reference.
    expect(res).toEqual(PLAN);
  });

  it("leaves out a lab with a stage that doesn't link, and reports what was asked for", async () => {
    // Stage 3 links to nothing, so stage 1 goes too: a lab goes in whole.
    const { svc, greedy, solver } = makeService({
      mode: "auto",
      rows: [
        cache(1, "Adventure Lab", "A1"),
        cache(2, "traditional"),
        cache(4, "traditional"),
      ],
      stages: [
        cache(1, "Adventure Lab", "A1"),
        cache(3, "Adventure Lab", "A1"),
      ],
      unreachableIds: [3],
    });
    const res = await svc.planLoop(ownerId, { ...input, cacheIds: [1, 2, 4] });
    expect(res.droppedCaches).toEqual([{ id: 1, reason: "unreachable" }]);
    // No lab is left to plan, so the fast planner does it.
    expect(solver.planLoop).not.toHaveBeenCalled();
    expect(greedy.planLoop).toHaveBeenCalledWith(
      ownerId,
      expect.objectContaining({ cacheIds: [2, 4] }),
    );
  });

  it("plans exactly the selected stages when completeAdventuresOnly is off", async () => {
    const { svc, solver } = makeService({
      mode: "auto",
      rows: [cache(1, "Adventure Lab", "A1"), cache(2, "traditional")],
      stages: [
        cache(1, "Adventure Lab", "A1"),
        cache(3, "Adventure Lab", "A1"),
      ],
    });
    const res = await svc.planLoop(ownerId, {
      ...input,
      completeAdventuresOnly: false,
    });
    expect(solver.planLoop).toHaveBeenCalledWith(
      ownerId,
      expect.objectContaining({ cacheIds: [1, 2] }),
    );
    expect(res.droppedCaches).toEqual([]);
  });
});

describe("ToursService.planLoop — never more than a tour holds (FR-T3)", () => {
  const placed = (c: Caches.CacheDTO, east: number): Caches.CacheDTO => ({
    ...c,
    location: { type: "Point", coordinates: [5 + east / 1000, 52] },
  });
  const ordinary = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      placed(cache(i + 1, "Traditional"), (i % 2 ? 1 : -1) * (i + 1)),
    );
  const stage = (id: number, adventureId: string, east = 0, found = false) =>
    placed(cache(id, "Adventure Lab", adventureId, found), east);
  const planned = async (
    opts: Parameters<typeof makeService>[0],
    completeAdventuresOnly: boolean,
  ) => {
    const { svc, solver, greedy } = makeService(opts);
    const res = await svc.planLoop(ownerId, {
      ...input,
      cacheIds: opts.rows.map((c) => c.id),
      completeAdventuresOnly,
    });
    const used = vi.mocked(solver.planLoop).mock.calls.length ? solver : greedy;
    return {
      ids: vi.mocked(used.planLoop).mock.calls[0]![1].cacheIds,
      planner: used === solver ? "solver" : "greedy",
      overLimit: res.droppedCaches
        .filter((d) => d.reason === "candidate-cap")
        .map((d) => d.id),
    };
  };

  it("completes a partly selected lab near the centre, whichever stage was asked for", async () => {
    const lab = [stage(101, "A"), stage(102, "A"), stage(103, "A")];
    for (const asked of [[lab[0]!], [lab[2]!], [lab[1]!, lab[0]!], lab]) {
      const { ids, overLimit } = await planned(
        { rows: [...ordinary(48), ...asked], stages: lab },
        true,
      );
      expect(ids).toHaveLength(50);
      expect(ids).toEqual(expect.arrayContaining([101, 102, 103]));
      // The farthest cache makes room.
      expect(overLimit).toEqual([48]);
    }
  });

  it("reports of a far lab only the stage that was asked for", async () => {
    const lab = [stage(101, "A", 900), stage(102, "A", -900)];
    const { ids, overLimit } = await planned(
      { rows: [...ordinary(50), lab[0]!], stages: lab },
      true,
    );
    expect(ids).toHaveLength(50);
    expect(overLimit).toEqual([101]);
  });

  it("fills the tour with single stages when they may be split", async () => {
    const lab = [stage(101, "A"), stage(102, "A"), stage(103, "A", 99)];
    const { ids, planner, overLimit } = await planned(
      { rows: [...ordinary(50), lab[0]!, lab[2]!], stages: lab },
      false,
    );
    expect(planner).toBe("solver");
    expect(ids).toHaveLength(50);
    expect(ids).toContain(101);
    expect(ids).not.toContain(102);
    // Stage 103 pulls the centre to its side: cache 49 on the other is farthest.
    expect(overLimit).toEqual([49, 103]);
  });

  it("uses the fast planner when the labs were left out", async () => {
    const lab = [stage(101, "A", 99), stage(102, "A", -99)];
    const { ids, planner, overLimit } = await planned(
      { rows: [...ordinary(50), ...lab], stages: lab },
      true,
    );
    expect(planner).toBe("greedy");
    expect(ids).toHaveLength(50);
    expect(overLimit).toEqual([101, 102]);
  });

  it("doesn't count found caches and stages", async () => {
    const lab = [stage(101, "A"), stage(102, "A", 0, true)];
    const found = placed(cache(300, "Traditional", null, true), 0);
    const { ids, overLimit } = await planned(
      { rows: [...ordinary(49), lab[0]!, found], stages: lab },
      true,
    );
    expect(ids).toHaveLength(50);
    expect(overLimit).toEqual([]);
  });

  it("says so when the only lab is larger than a tour", async () => {
    const lab = Array.from({ length: 60 }, (_, i) => stage(i + 1, "A", i));
    await expect(planned({ rows: lab, stages: lab }, true)).rejects.toThrow(
      "Can't plan this: a tour holds up to 50 caches, and an Adventure Lab in it has more.",
    );
  });
});

describe("ToursService.planLoop — found caches are left out", () => {
  it("replanning a tour with a found cache routes only the caches still to find", async () => {
    const { svc, greedy } = makeService({
      mode: "auto",
      rows: [
        cache(1, "traditional"),
        cache(2, "traditional", null, true),
        cache(3, "traditional"),
      ],
    });
    const res = await svc.planLoop(ownerId, {
      ...input,
      cacheIds: [1, 2, 3],
    } as unknown as Tours.PlanLoopInput);
    expect(greedy.planLoop).toHaveBeenCalledWith(
      ownerId,
      expect.objectContaining({ cacheIds: [1, 3] }),
    );
    expect(res.droppedCaches).toContainEqual({ id: 2, reason: "found" });
    expect(res.droppedCacheIds).toContain(2);
  });

  it("does not pull an Adventure Lab's found stages back in", async () => {
    const { svc, solver } = makeService({
      mode: "auto",
      rows: [cache(1, "Adventure Lab", "A1"), cache(2, "traditional")],
      stages: [
        cache(1, "Adventure Lab", "A1"),
        cache(3, "Adventure Lab", "A1", true),
        cache(4, "Adventure Lab", "A1"),
      ],
    });
    await svc.planLoop(ownerId, input);
    const sent = vi.mocked(solver.planLoop).mock.calls[0]![1];
    expect([...sent.cacheIds].sort()).toEqual([1, 2, 4]);
  });

  it("says so when fewer than two caches are still to find", async () => {
    const { svc, greedy } = makeService({
      mode: "auto",
      rows: [cache(1, "traditional", null, true), cache(2, "traditional")],
    });
    await expect(svc.planLoop(ownerId, input)).rejects.toThrow(/already found/);
    expect(greedy.planLoop).not.toHaveBeenCalled();
  });
});
