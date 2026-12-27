// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import type { Caches, Routing } from "@gctp/shared";
import type { CachesRepository } from "../caches/caches.repository.js";
import type { RoutingService } from "../routing/routing.service.js";
import type { AdventureLabEnricher } from "../sources/adventure-lab/al-enricher.service.js";
import { ToursService } from "./tours.service.js";

/** Minimal CacheDTO-ish stub — only the fields augment reads. */
function cache(
  id: number,
  lng: number,
  lat: number,
  adventureId: string | null = null,
): Caches.CacheDTO {
  return {
    id,
    adventureId,
    location: { type: "Point", coordinates: [lng, lat] },
  } as unknown as Caches.CacheDTO;
}

type Links = (a: number, b: number) => boolean;

/** 100 m between caches that link, no route between others. */
function makeMatrix(ids: readonly number[], links: Links): Routing.Matrix {
  const list = [...ids];
  return {
    profile: "foot",
    cacheIds: list,
    legs: list.map((a) =>
      list.map((b) =>
        a === b
          ? { meters: 0, seconds: 0 }
          : links(a, b)
            ? { meters: 100, seconds: 100 }
            : null,
      ),
    ),
  };
}

/** Build a ToursService with only the collaborators augment touches stubbed. */
function makeService(opts: {
  enabled: boolean;
  clusterRows: Caches.CacheDTO[];
  nearbyLabs: Caches.CacheDTO[];
  unreachableIds?: number[];
  /** Instead of `unreachableIds`: which caches link. */
  links?: Links;
}) {
  const enrich = vi.fn().mockResolvedValue({ importedCaches: 0 });
  const adventureLab = {
    get enabled() {
      return opts.enabled;
    },
    enrich,
  } as unknown as AdventureLabEnricher;
  const cachesRepo = {
    findByIds: vi.fn().mockResolvedValue(opts.clusterRows),
    find: vi.fn().mockResolvedValue(opts.nearbyLabs),
  } as unknown as CachesRepository;
  const unreachable = new Set(opts.unreachableIds ?? []);
  const links =
    opts.links ?? ((a, b) => !unreachable.has(a) && !unreachable.has(b));
  const routing = {
    getMatrix: vi
      .fn()
      .mockImplementation(async (_ownerId: string, ids: number[]) =>
        makeMatrix(ids, links),
      ),
  } as unknown as RoutingService;

  const svc = new ToursService(
    null as never, // planner (TOUR_PLANNER)
    null as never, // greedy
    null as never, // solver
    null as never, // config
    null as never, // caches (CachesService)
    cachesRepo,
    null as never, // cacheLanduse
    routing,
    null as never, // routingRepo
    null as never, // osrm
    null as never, // osrmVersion
    adventureLab,
    null as never, // places (PlacesRepository) — unused by augment paths
  );
  return { svc, enrich };
}

const AUGMENT_INPUT = { cacheIds: [1, 2], maxLinkMeters: 1500 };

describe("ToursService.augmentClusterWithLabs", () => {
  it("returns the input unchanged when the admin flag is off", async () => {
    const { svc, enrich } = makeService({
      enabled: false,
      clusterRows: [],
      nearbyLabs: [],
    });
    const res = await svc.augmentClusterWithLabs("o1", AUGMENT_INPUT);
    expect(res).toEqual({
      cacheIds: [1, 2],
      added: 0,
      skipped: 0,
      skippedOverLimit: 0,
    });
    expect(enrich).not.toHaveBeenCalled();
  });

  it("adds nearby labs nearest-first, dropping ones already in the cluster", async () => {
    // Cluster of two caches around (5.00, 52.00); centroid ~ (5.0005, 52.0).
    const clusterRows = [cache(1, 5.0, 52.0), cache(2, 5.001, 52.0)];
    // Nearby labs: 10 is already in the cluster (must be excluded), 11 is far,
    // 12 is near. Expect near (12) before far (11).
    const nearbyLabs = [
      cache(10, 5.0005, 52.0), // dup of an existing id
      cache(11, 5.02, 52.0), // far
      cache(12, 5.0009, 52.0), // near
    ];
    // Make id 10 collide with a cluster id by reusing id 1.
    nearbyLabs[0]!.id = 1;
    const { svc, enrich } = makeService({
      enabled: true,
      clusterRows,
      nearbyLabs,
    });

    const res = await svc.augmentClusterWithLabs("o1", AUGMENT_INPUT);

    expect(enrich).toHaveBeenCalledOnce();
    // Originals kept; only fresh labs appended, nearest (12) before far (11).
    expect(res.cacheIds).toEqual([1, 2, 12, 11]);
    expect(res.added).toBe(2);
    expect(res.skipped).toBe(0);
  });

  it("skips a nearby lab that doesn't connect to the cluster's walking graph", async () => {
    const clusterRows = [cache(1, 5.0, 52.0), cache(2, 5.001, 52.0)];
    // 12 connects (cohesive); 11 is straight-line near-ish but across a barrier
    // (no walking route) → must be skipped, not added.
    const nearbyLabs = [cache(11, 5.005, 52.0), cache(12, 5.0009, 52.0)];
    const { svc } = makeService({
      enabled: true,
      clusterRows,
      nearbyLabs,
      unreachableIds: [11],
    });

    const res = await svc.augmentClusterWithLabs("o1", AUGMENT_INPUT);

    expect(res.cacheIds).toEqual([1, 2, 12]);
    expect(res.added).toBe(1);
    expect(res.skipped).toBe(1);
    expect(res.skippedOverLimit).toBe(0);
  });

  it("adds the labs that connect to any part of a cluster that isn't linked", async () => {
    const pairs = ["1-11", "2-12", "12-13"];
    const { svc } = makeService({
      enabled: true,
      clusterRows: [cache(1, 5.0, 52.0), cache(2, 5.001, 52.0)],
      nearbyLabs: [
        cache(11, 5.002, 52.0, "at-1"),
        cache(12, 5.003, 52.0, "at-2"),
        cache(13, 5.004, 52.0, "at-2"),
        cache(14, 5.005, 52.0, "at-neither"),
      ],
      links: (a, b) => pairs.includes(`${Math.min(a, b)}-${Math.max(a, b)}`),
    });
    expect(await svc.augmentClusterWithLabs("o1", AUGMENT_INPUT)).toEqual({
      cacheIds: [1, 2, 11, 12, 13],
      added: 3,
      skipped: 1,
      skippedOverLimit: 0,
    });
  });

  it("adds the labs it added before the choice of a tour shared its rule", async () => {
    // The rule as it was: every stage can be reached from the cluster, step by
    // step, also over stages of other nearby labs.
    const addedBefore = (labs: number[][], links: Links) => {
      const todo = new Set(labs.flat());
      const reached = [1, 2];
      for (const a of reached)
        for (const b of todo)
          if (links(a, b)) {
            todo.delete(b);
            reached.push(b);
          }
      return labs.filter((stages) => stages.every((id) => !todo.has(id)));
    };
    const clusterRows = [cache(1, 5.0, 52.0), cache(2, 5.001, 52.0)];
    let some = 0;
    for (let seed = 1; seed <= 200; seed++) {
      // Five labs of three stages; about one in six pairs links.
      const labs = [10, 20, 30, 40, 50].map((id) => [id, id + 1, id + 2]);
      const links: Links = (a, b) => {
        if (a + b === 3) return true; // the cluster itself is linked
        const [low, high] = [Math.min(a, b), Math.max(a, b)];
        const x = Math.sin(low * 12.9898 + high * 78.233 + seed) * 43_758.5453;
        return x - Math.floor(x) < 0.17;
      };
      const { svc } = makeService({
        enabled: true,
        clusterRows,
        nearbyLabs: labs.flatMap((stages, i) =>
          stages.map((id) => cache(id, 5.002 + i / 1000, 52.0, `lab-${i}`)),
        ),
        links,
      });
      const before = addedBefore(labs, links);
      const res = await svc.augmentClusterWithLabs("o1", AUGMENT_INPUT);
      expect(res, `seed ${seed}`).toEqual({
        cacheIds: [1, 2, ...before.flat()],
        added: before.length * 3,
        skipped: labs.length - before.length,
        skippedOverLimit: 0,
      });
      if (before.length > 0 && before.length < labs.length) some++;
    }
    // Otherwise it proves nothing: all or none of the labs.
    expect(some).toBeGreaterThan(50);
  });

  it("tells a lab that doesn't fit the limit from one that doesn't connect", async () => {
    // 49 caches: one more fits, a lab of two stages doesn't.
    const clusterRows = Array.from({ length: 49 }, (_, i) =>
      cache(i + 1, 5.0, 52.0),
    );
    const nearbyLabs = [
      cache(101, 5.0001, 52.0, "two-stages"),
      cache(102, 5.0002, 52.0, "two-stages"),
      cache(103, 5.0003, 52.0, "one-stage"),
      cache(104, 5.0004, 52.0, "not-connected"),
    ];
    const { svc } = makeService({
      enabled: true,
      clusterRows,
      nearbyLabs,
      unreachableIds: [104],
    });
    const cacheIds = clusterRows.map((c) => c.id);
    const res = await svc.augmentClusterWithLabs("o1", {
      cacheIds,
      maxLinkMeters: 1500,
    });
    expect(res).toEqual({
      cacheIds: [...cacheIds, 103],
      added: 1,
      skipped: 2,
      skippedOverLimit: 1,
    });
  });
});
