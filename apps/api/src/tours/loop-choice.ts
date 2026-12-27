// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Tours, type Routing } from "@gctp/shared";
import { largestOf, linkedGroups, linkedOnFoot } from "./adventure-cohesion.js";
import { haversineMeters } from "./strategies/greedy/equirectangular.js";

/** What the choice needs of a cache. */
export interface LoopCache {
  id: number;
  adventureId?: string | null;
  location: { coordinates: readonly number[] };
}

/** One cache, or an Adventure Lab with all its stages still to find. */
interface Unit {
  /** Lowest first. */
  ids: number[];
  distance: number;
}

/** The plan's settings that change which caches it takes. */
export type LoopSettings = Pick<
  Tours.PlanLoopInput,
  "completeAdventuresOnly" | "maxLinkMeters"
>;

export interface LoopChoice {
  /** What a tour takes: linked on foot, `MAX_LOOP_CACHES` at most. */
  chosenIds: number[];
  /** Can't be linked on foot to the caches the tour is chosen from. */
  unreachableIds: number[];
  /** Left out because a tour holds no more. */
  overLimitIds: number[];
  /** What to tell when fewer than two caches are chosen. */
  refusal: string | null;
}

/**
 * How many caches, nearest the centre, the choice looks at. Bounds the walking
 * distances to look up, and leaves room to go round what can't be linked.
 */
const POOL_CACHES = 100;

/**
 * Which caches of a set one tour takes (FR-T3.1): caches that link on foot,
 * starting near the centre of the set and growing outward, `MAX_LOOP_CACHES` at
 * most. With `completeAdventuresOnly` an Adventure Lab goes in whole or not at
 * all; `caches` then holds all its stages still to find.
 *
 * The answer depends only on the set and the settings, not on the order, so
 * planning the same set again gives the same caches. `matrixOf` is asked once.
 */
export async function chooseForLoop(
  caches: readonly LoopCache[],
  settings: LoopSettings,
  matrixOf: (ids: number[]) => Promise<Routing.Matrix>,
): Promise<LoopChoice> {
  const units = nearestFirst(caches, settings.completeAdventuresOnly);
  const pool: Unit[] = [];
  let labTooLarge = false;
  for (const unit of units) {
    if (unit.ids.length > Tours.MAX_LOOP_CACHES) labTooLarge = true;
    else if (sizeOf(pool) + unit.ids.length <= POOL_CACHES) pool.push(unit);
  }

  const poolIds = idsOf(pool);
  const matrix = await matrixOf(poolIds);
  const linked = linkedOnFoot(
    matrix.cacheIds,
    (i, j) => matrix.legs[i]?.[j]?.meters,
    settings.maxLinkMeters,
  );
  const { group, labSplit } = linkedGroup(pool, linked);
  const chosenIds = idsOf(
    sizeOf(group) <= Tours.MAX_LOOP_CACHES ? group : grow(group, linked),
  );

  const inPool = new Set(poolIds);
  const inGroup = new Set(idsOf(group));
  const chosen = new Set(chosenIds);
  const leftOut = idsOf(units).filter((id) => !chosen.has(id));
  const unreachable = (id: number) => inPool.has(id) && !inGroup.has(id);
  return {
    chosenIds,
    unreachableIds: leftOut.filter(unreachable),
    overLimitIds: leftOut.filter((id) => !unreachable(id)),
    refusal:
      chosenIds.length >= 2
        ? null
        : labTooLarge
          ? Tours.LAB_TOO_LARGE_MESSAGE
          : labSplit
            ? Tours.LAB_NOT_REACHABLE_MESSAGE
            : Tours.TOO_FEW_LINKED_MESSAGE,
  };
}

const idsOf = (units: readonly Unit[]) =>
  units.flatMap((u) => u.ids).sort((a, b) => a - b);
const sizeOf = (units: readonly Unit[]) =>
  units.reduce((n, u) => n + u.ids.length, 0);

/** A lab is as near as its nearest stage; the lowest id goes first in a tie. */
function nearestFirst(caches: readonly LoopCache[], wholeLabs: boolean) {
  // In a fixed order, so that rounding doesn't depend on the order asked in.
  const members = [...new Map(caches.map((c) => [c.id, c])).values()].sort(
    (a, b) => a.id - b.id,
  );
  const mean = (axis: 0 | 1) =>
    members.reduce((sum, c) => sum + c.location.coordinates[axis]!, 0) /
    members.length;
  const centre: [number, number] = [mean(0), mean(1)];

  const units = new Map<string, Unit>();
  for (const c of members) {
    const [lng, lat] = c.location.coordinates;
    // Whole centimetres: equal distances stay equal after rounding errors.
    const distance = Math.round(haversineMeters(centre, [lng!, lat!]) * 100);
    const key =
      wholeLabs && c.adventureId ? `lab:${c.adventureId}` : `cache:${c.id}`;
    const unit = units.get(key);
    if (unit) {
      unit.ids.push(c.id);
      unit.distance = Math.min(unit.distance, distance);
    } else {
      units.set(key, { ids: [c.id], distance });
    }
  }
  return [...units.values()].sort(
    (a, b) => a.distance - b.distance || a.ids[0]! - b.ids[0]!,
  );
}

type Linked = ReturnType<typeof linkedOnFoot>;

/**
 * The largest group of units that link on foot. A lab whose stages are in
 * different groups goes first: it can't be in any tour, and without it other
 * labs may fall apart too.
 */
function linkedGroup(
  pool: readonly Unit[],
  linked: Linked,
): { group: Unit[]; labSplit: boolean } {
  let units = [...pool];
  for (;;) {
    const groups = linkedGroups(idsOf(units), linked);
    const whole = units.filter((u) =>
      groups.some((g) => u.ids.every((id) => g.has(id))),
    );
    if (whole.length === units.length) {
      const largest = largestOf(groups);
      return {
        group: units.filter((u) => largest.has(u.ids[0]!)),
        labSplit: units.length < pool.length,
      };
    }
    units = whole;
  }
}

/**
 * At most `MAX_LOOP_CACHES` of a larger group, still linked: from the unit
 * nearest the centre outward. Labs that link only through each other can stop
 * that early; then the next unit is tried as the start.
 */
function grow(group: readonly Unit[], linked: Linked): Unit[] {
  const ids = idsOf(group);
  const links = new Map(
    ids.map((a) => [a, new Set(ids.filter((b) => linked(a, b)))]),
  );
  /** All caches of the unit link to `near`, or through the unit itself. */
  const joins = (unit: Unit, near: ReadonlySet<number>): boolean => {
    const reached = unit.ids.filter((id) => near.has(id));
    // Also visits what is added on the way.
    for (const id of reached)
      for (const next of unit.ids)
        if (links.get(id)!.has(next) && !reached.includes(next))
          reached.push(next);
    return reached.length === unit.ids.length;
  };

  let best: Unit[] = [];
  for (const start of group) {
    if (!joins(start, new Set([start.ids[0]!]))) continue;
    const chosen = new Set<Unit>();
    const near = new Set<number>();
    let size = 0;
    let next: Unit | undefined = start;
    while (next) {
      chosen.add(next);
      size += next.ids.length;
      for (const id of next.ids) for (const n of links.get(id)!) near.add(n);
      next = group.find(
        (u) =>
          !chosen.has(u) &&
          size + u.ids.length <= Tours.MAX_LOOP_CACHES &&
          joins(u, near),
      );
    }
    if (size > sizeOf(best)) best = [...chosen];
    if (size === Tours.MAX_LOOP_CACHES) break;
  }
  return best;
}
