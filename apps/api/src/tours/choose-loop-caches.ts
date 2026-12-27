// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { haversineMeters } from "./strategies/greedy/equirectangular.js";

/** What the choice needs of a cache. */
export interface LoopCache {
  id: number;
  adventureId?: string | null;
  location: { coordinates: readonly number[] };
}

/** One cache, or an Adventure Lab with all its stages still to find. */
interface Unit {
  members: LoopCache[];
  lowestId: number;
  distance: number;
}

/**
 * Which caches of a set that is too large for one tour to plan (FR-T3): those
 * nearest the centre of the set, `max` at most. An Adventure Lab goes in whole
 * or not at all and is as near as its nearest stage. One that no longer fits is
 * passed over, so a cache farther out can still take the room.
 *
 * `stages` are all stages still to find of the labs in `caches`; pass none to
 * choose stage by stage. The ones not in `caches` count for the room and the
 * centre. So planning the stops and the left-out caches of an earlier plan,
 * which has them too, chooses the same caches again.
 */
export function chooseLoopCaches(
  caches: readonly LoopCache[],
  stages: readonly LoopCache[],
  max: number,
): { chosenIds: number[]; leftOutIds: number[] } {
  const wholeLabs = new Set(stages.map((s) => s.adventureId).filter(Boolean));
  const all = new Map([...stages, ...caches].map((c) => [c.id, c] as const));
  // In a fixed order, so that rounding doesn't depend on the order asked in.
  const members = [...all.values()].sort((a, b) => a.id - b.id);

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
      c.adventureId && wholeLabs.has(c.adventureId)
        ? `lab:${c.adventureId}`
        : `cache:${c.id}`;
    const unit = units.get(key);
    if (unit) {
      unit.members.push(c);
      unit.distance = Math.min(unit.distance, distance);
    } else {
      units.set(key, { members: [c], lowestId: c.id, distance });
    }
  }

  const chosen = new Set<number>();
  for (const unit of [...units.values()].sort(
    (a, b) => a.distance - b.distance || a.lowestId - b.lowestId,
  )) {
    if (chosen.size + unit.members.length > max) continue;
    for (const c of unit.members) chosen.add(c.id);
  }

  const askedIds = [...new Set(caches.map((c) => c.id))];
  return {
    chosenIds: askedIds.filter((id) => chosen.has(id)),
    leftOutIds: askedIds.filter((id) => !chosen.has(id)),
  };
}
