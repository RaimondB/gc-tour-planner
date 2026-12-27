// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import type { Routing } from "@gctp/shared";
import { chooseForLoop, type LoopCache } from "./loop-choice.js";

const MAX = 50;
const LINK = 1000;
const M_PER_DEG_LAT = 111_195;
const M_PER_DEG_LNG = M_PER_DEG_LAT * Math.cos((52 * Math.PI) / 180);

/** A cache `east` and `north` metres from [5, 52]. */
const cache = (
  id: number,
  east: number,
  north = 0,
  adventureId: string | null = null,
): LoopCache => ({
  id,
  adventureId,
  location: {
    coordinates: [5 + east / M_PER_DEG_LNG, 52 + north / M_PER_DEG_LAT],
  },
});

type Walk = (a: LoopCache, b: LoopCache) => number | null;
const straight: Walk = (a, b) => {
  const [ax, ay] = a.location.coordinates;
  const [bx, by] = b.location.coordinates;
  return Math.hypot((bx! - ax!) * M_PER_DEG_LNG, (by! - ay!) * M_PER_DEG_LAT);
};

/** The walking distances between `caches`, as the routing service gives them. */
const matrixOf = (caches: readonly LoopCache[], walk: Walk) => {
  const byId = new Map(caches.map((c) => [c.id, c]));
  return vi.fn(async (ids: number[]): Promise<Routing.Matrix> => {
    const members = ids.map((id) => byId.get(id)!);
    return {
      profile: "foot",
      cacheIds: ids,
      legs: members.map((a) =>
        members.map((b) => {
          const meters = a === b ? 0 : walk(a, b);
          return meters === null ? null : { meters, seconds: meters };
        }),
      ),
    };
  });
};

const choose = (
  caches: readonly LoopCache[],
  completeAdventuresOnly = true,
  walk = straight,
  maxLinkMeters = LINK,
) =>
  chooseForLoop(
    caches,
    { completeAdventuresOnly, maxLinkMeters },
    matrixOf(caches, walk),
  );

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** `n` caches on alternating sides of the centre, each a step farther out. */
const around = (n: number, step = 10) =>
  range(1, n).map((i) => cache(i, (i % 2 ? 1 : -1) * i * step));

describe("chooseForLoop", () => {
  it("takes a set that links and fits whole", async () => {
    expect(await choose(around(50))).toEqual({
      chosenIds: range(1, 50),
      unreachableIds: [],
      overLimitIds: [],
      refusal: null,
    });
  });

  it("takes the 50 nearest the centre when all link", async () => {
    const { chosenIds, overLimitIds, unreachableIds } = await choose(
      around(64),
    );
    expect(chosenIds).toEqual(range(1, 50));
    expect(overLimitIds).toEqual(range(51, 64));
    expect(unreachableIds).toEqual([]);
  });

  it("takes the lowest id of two that are equally near", async () => {
    const set = [...around(49), cache(80, 0, 700), cache(70, 0, -700)];
    for (const asked of [set, [...set].reverse()])
      expect((await choose(asked)).overLimitIds).toEqual([80]);
  });

  it("looks up the walking distances once, for 100 caches at most", async () => {
    const lab = range(201, 204).map((id) => cache(id, 0, id, "lab"));
    const set = [...around(180), ...lab];
    const lookup = matrixOf(set, straight);
    await chooseForLoop(
      set,
      { completeAdventuresOnly: true, maxLinkMeters: LINK },
      lookup,
    );
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0]![0]).toEqual([
      ...range(1, 96),
      ...range(201, 204),
    ]);
  });

  it("passes over a lab that doesn't fit in those 100, for a cache farther out", async () => {
    // Farther than cache 98, nearer than cache 99.
    const lab = [985, -985, 986, -986].map((north, i) =>
      cache(201 + i, 0, north, "lab"),
    );
    const set = [...around(102), ...lab];
    const lookup = matrixOf(set, straight);
    const { overLimitIds } = await chooseForLoop(
      set,
      { completeAdventuresOnly: true, maxLinkMeters: LINK },
      lookup,
    );
    expect(lookup.mock.calls[0]![0]).toEqual(range(1, 100));
    expect(overLimitIds).toEqual([...range(51, 102), ...range(201, 204)]);
  });

  it("calls what is beyond those 100 over the limit, not unreachable", async () => {
    const far = range(101, 105).map((id) => cache(id, 0, 50_000 + id));
    // Balanced, so that the centre stays where it is.
    const other = range(106, 110).map((id) => cache(id, 0, -50_000 - id));
    const { unreachableIds, overLimitIds } = await choose([
      ...around(100),
      ...far,
      ...other,
    ]);
    expect(unreachableIds).toEqual([]);
    expect(overLimitIds).toEqual(range(51, 110));
  });

  it("goes round a cache near the centre that can't be reached", async () => {
    const island = cache(99, 0, 1);
    const { chosenIds, unreachableIds } = await choose(
      [...around(60), island],
      true,
      (a, b) => (a === island || b === island ? null : straight(a, b)),
    );
    expect(chosenIds).toEqual(range(1, 50));
    expect(unreachableIds).toEqual([99]);
  });

  it("links two caches when one of the two ways is short enough", async () => {
    const pair = [cache(1, 0), cache(2, 10)];
    const oneWay: Walk = (a) => (a.id === 1 ? LINK : null);
    expect((await choose(pair, true, oneWay)).chosenIds).toEqual([1, 2]);
    const tooFar: Walk = (a) => (a.id === 1 ? LINK + 1 : null);
    expect((await choose(pair, true, tooFar)).chosenIds).toEqual([1]);
  });

  it("takes a lab whole, as near as its nearest stage", async () => {
    const lab = [cache(101, 0, 0, "lab"), cache(102, 0, 900, "lab")];
    const { chosenIds, overLimitIds } = await choose([...around(50), ...lab]);
    expect(chosenIds).toEqual([...range(1, 48), 101, 102]);
    expect(overLimitIds).toEqual([49, 50]);
  });

  it("passes over a lab that no longer fits, for a cache farther out", async () => {
    const lab = [cache(101, 0, 495, "lab"), cache(102, 0, -495, "lab")];
    const { chosenIds, overLimitIds } = await choose([...around(52), ...lab]);
    expect(chosenIds).toEqual(range(1, 50));
    expect(overLimitIds).toEqual([51, 52, 101, 102]);
  });

  it("takes stages one by one without the setting", async () => {
    const lab = [cache(101, 0, 0, "lab"), cache(102, 0, 900, "lab")];
    const { chosenIds } = await choose([...around(50), ...lab], false);
    expect(chosenIds).toEqual([...range(1, 49), 101]);
  });

  it("gives a lab with a stage that can't be reached no places, also in a small set", async () => {
    const lab = [cache(101, 0, 0, "lab"), cache(102, 5000, 0, "lab")];
    expect(await choose([...around(20), ...lab])).toEqual({
      chosenIds: range(1, 20),
      unreachableIds: [101, 102],
      overLimitIds: [],
      refusal: null,
    });
  });

  it("leaves out split labs before it takes the largest group", async () => {
    // Left: 3 caches and 3 stages, each of a lab with its other stage right.
    // Right: 5 caches. By size alone the left would win, and lose its labs.
    const left = [1, 2, 3].map((id) => cache(id, id * 10));
    const right = [4, 5, 6, 7, 8].map((id) => cache(id, 5000 + id * 10));
    const labs = [11, 12, 13].flatMap((id) => [
      cache(id, id * 10, 0, `lab-${id}`),
      cache(id + 10, 9000 + id * 2000, 0, `lab-${id}`),
    ]);
    const choice = await choose([...left, ...right, ...labs]);
    expect(choice.chosenIds).toEqual([4, 5, 6, 7, 8]);
  });

  it("leaves out a lab that only links through a split lab", async () => {
    const split = [cache(11, 900, 0, "a"), cache(12, 9000, 0, "a")];
    const behind = [cache(21, 1800, 0, "b"), cache(22, 1810, 0, "b")];
    const choice = await choose([
      ...range(1, 5).map((id) => cache(id, id)),
      ...split,
      ...behind,
    ]);
    expect(choice.chosenIds).toEqual(range(1, 5));
    expect(choice.unreachableIds).toEqual([11, 12, 21, 22]);
  });

  it("starts at the next one when growing from the nearest stops early", async () => {
    // Nearest the centre: 2 caches that link to the others only through a lab
    // of 49, which doesn't fit with them.
    const near = [cache(1, 0), cache(2, 1)];
    const lab = range(101, 149).map((id) => cache(id, 0, id, "lab"));
    const other = range(201, 210).map((id) => cache(id, 0, 500 + id));
    const isNear = (c: LoopCache) => c.id <= 2;
    const isLab = (c: LoopCache) => c.adventureId === "lab";
    const { chosenIds } = await choose(
      [...near, ...lab, ...other],
      true,
      (a, b) => (isNear(a) === isNear(b) || isLab(a) || isLab(b) ? 500 : null),
    );
    expect(chosenIds).toHaveLength(MAX);
    expect(chosenIds).toEqual(expect.arrayContaining(range(101, 149)));
  });

  it("keeps the start nearest the centre when a later one gives as many", async () => {
    // Two labs of 26 that link, but don't fit together. The nearer one has the
    // higher ids.
    const farther = range(1, 26).map((id) => cache(id, 300, id, "farther"));
    const nearer = range(101, 126).map((id) =>
      cache(id, id === 101 ? 140 : 0, id - 100, "nearer"),
    );
    const { chosenIds, overLimitIds } = await choose([...farther, ...nearer]);
    expect(chosenIds).toEqual(range(101, 126));
    expect(overLimitIds).toEqual(range(1, 26));
  });

  it.each([
    [
      "a lab has more stages than a tour holds",
      range(1, 51).map((id) => cache(id, id, 0, "lab")),
      "Can't plan this: a tour holds up to 50 caches, and an Adventure Lab in it has more.",
    ],
    [
      "a lab can't be reached whole",
      [cache(1, 0, 0, "lab"), cache(2, 5, 0, "lab"), cache(3, 5000, 0, "lab")],
      "Can't plan this: not all stages of its Adventure Lab can be reached on foot.",
    ],
    [
      "no two caches link",
      range(1, 60).map((id) => cache(id, id * 5000)),
      "Can't plan this: too few of these caches can be linked on foot.",
    ],
  ])("says why it chooses nothing when %s", async (_, set, text) => {
    expect((await choose(set)).refusal).toBe(text);
  });
});

/**
 * Random sets that are hard on the rules. The checks don't use the code under
 * test. A fixed seed: the same sets every time.
 */
describe("chooseForLoop on random sets", () => {
  interface World {
    caches: LoopCache[];
    walk: Walk;
    maxLink: number;
  }
  type Random = () => number;

  const randomFrom = (seed: number): Random => {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const int = (r: Random, from: number, to: number) =>
    from + Math.floor(r() * (to - from + 1));
  const shuffled = <T>(r: Random, list: readonly T[]): T[] =>
    list
      .map((value) => ({ value, key: r() }))
      .sort((a, b) => a.key - b.key)
      .map(({ value }) => value);

  /** Caches and labs of 1 to 12 stages at `spot`s; some pairs have no route. */
  function scattered(r: Random, spot: () => [number, number]) {
    const caches: LoopCache[] = [];
    const add = ([x, y]: [number, number], lab: string | null) =>
      caches.push(cache(caches.length + 1, x, y, lab));
    for (let n = int(r, 2, 120); n > 0; n--) add(spot(), null);
    for (let lab = int(r, 0, 15); lab > 0; lab--) {
      const [x, y] = spot();
      const spread = r() < 0.5 ? 400 : 2500;
      for (let n = int(r, 1, 12); n > 0; n--)
        add([x + (r() - 0.5) * spread, y + (r() - 0.5) * spread], `L${lab}`);
    }
    const salt = int(r, 1, 1e6);
    const broken = r() * 0.4;
    const walk: Walk = (a, b) => {
      const noise = Math.abs(Math.sin(a.id * 12.9898 + b.id * 78.233 + salt));
      return noise < broken ? null : straight(a, b) * (1.1 + noise * 0.4);
    };
    return { caches, walk, maxLink: [300, 800, 1500][int(r, 0, 2)]! };
  }

  const WORLDS: Record<string, (r: Random) => World> = {
    "a town": (r) => {
      const size = int(r, 1500, 4000);
      return scattered(r, () => [r() * size, r() * size]);
    },
    "groups with gaps": (r) => {
      const groups = range(1, int(r, 2, 6)).map(() => [r() * 6000, r() * 6000]);
      return scattered(r, () => {
        const [x, y] = groups[int(r, 0, groups.length - 1)]!;
        return [x! + r() * 600, y! + r() * 600];
      });
    },
    // On paths where only neighbours link, with the stages of labs in turn.
    "interlocked labs": (r) => {
      const caches: LoopCache[] = [];
      let lab = 0;
      const paths = int(r, 3, 8);
      for (let p = 0; p < paths; p++) {
        const angle = (p / paths) * 2 * Math.PI;
        let out = r() < 0.5 ? 200 : 1400;
        const add = (name: string | null) => {
          caches.push(
            cache(
              caches.length + 1,
              Math.cos(angle) * out,
              Math.sin(angle) * out,
              name,
            ),
          );
          out += 200;
        };
        for (let block = int(r, 1, 4); block > 0; block--) {
          const names = range(1, int(r, 1, 4)).map(() => `L${++lab}`);
          for (let stage = int(r, 2, 5); stage > 0; stage--) names.forEach(add);
          for (let n = int(r, 0, 3); n > 0; n--) add(null);
        }
      }
      return { caches, walk: straight, maxLink: 330 };
    },
  };

  /** Written without the link rule of the app. */
  function isOneGroup({ caches, walk, maxLink }: World, ids: number[]) {
    const members = caches.filter((c) => ids.includes(c.id));
    const todo = new Set(members.slice(1));
    const reached = members.slice(0, 1);
    for (const a of reached)
      for (const b of todo)
        if (
          (walk(a, b) ?? Infinity) <= maxLink ||
          (walk(b, a) ?? Infinity) <= maxLink
        ) {
          todo.delete(b);
          reached.push(b);
        }
    return todo.size === 0;
  }

  const SETS = 25;
  for (const [name, makeWorld] of Object.entries(WORLDS))
    it.each([true, false])(`${name}, labs whole: %s`, async (whole) => {
      const r = randomFrom(20261227);
      let large = 0;
      for (let set = 0; set < SETS; set++) {
        const world = makeWorld(r);
        const { caches, walk, maxLink } = world;
        const first = await choose(caches, whole, walk, maxLink);
        const { chosenIds, unreachableIds, overLimitIds } = first;
        const chosen = new Set(chosenIds);
        const at = `set ${set}`;
        if (overLimitIds.length > 0) large++;

        const again = shuffled(r, caches);
        expect(await choose(again, whole, walk, maxLink), at).toEqual(first);
        expect(chosenIds.length, at).toBeLessThanOrEqual(MAX);
        expect(isOneGroup(world, chosenIds), at).toBe(true);
        // Each cache gets one answer.
        expect(
          [...chosenIds, ...unreachableIds, ...overLimitIds].sort(
            (a, b) => a - b,
          ),
          at,
        ).toEqual(caches.map((c) => c.id));
        if (whole)
          for (const c of caches)
            if (c.adventureId && chosen.has(c.id))
              for (const s of caches)
                if (s.adventureId === c.adventureId)
                  expect(chosen.has(s.id), at).toBe(true);
      }
      // Otherwise these sets prove nothing about the limit.
      expect(large).toBeGreaterThan(SETS / 5);
    });
});
