// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Which caches link on foot (FR-T13): the one rule for the choice of a tour's
 * caches, both planners and Add Adventure Labs. Pure: the caller brings the
 * walking distances.
 */

/** Whether two caches, by id, are linked. */
export type Linked = (a: number, b: number) => boolean;

/**
 * Two caches are linked when the shorter of the two ways between them is at most
 * `maxLinkMeters`, the same cap as Pass-1's walking graph. `metersAt(i, j)` is
 * the way from `ids[i]` to `ids[j]`, nothing when there is none. Ids that aren't
 * in `ids` are linked to nothing.
 */
export function linkedOnFoot(
  ids: readonly number[],
  metersAt: (i: number, j: number) => number | null | undefined,
  maxLinkMeters: number,
): Linked {
  const indexOf = new Map(ids.map((id, i) => [id, i]));
  return (a, b) => {
    const i = indexOf.get(a);
    const j = indexOf.get(b);
    if (i === undefined || j === undefined) return false;
    const there = metersAt(i, j) ?? Number.POSITIVE_INFINITY;
    const back = metersAt(j, i) ?? Number.POSITIVE_INFINITY;
    return Math.min(there, back) <= maxLinkMeters;
  };
}

/** The groups of `ids` in which each cache links to the others, step by step. */
export function linkedGroups(
  ids: readonly number[],
  linked: Linked,
): Set<number>[] {
  const todo = new Set(ids);
  const groups: Set<number>[] = [];
  for (const start of ids) {
    if (!todo.delete(start)) continue;
    // Also visits what is added on the way.
    const group = new Set([start]);
    for (const id of group)
      for (const next of todo)
        if (linked(id, next)) {
          todo.delete(next);
          group.add(next);
        }
    groups.push(group);
  }
  return groups;
}

/** The largest group; of equally large ones the one with the lowest id. */
export function largestOf(
  groups: readonly ReadonlySet<number>[],
): ReadonlySet<number> {
  let best: ReadonlySet<number> = new Set();
  for (const group of groups)
    if (
      group.size > best.size ||
      (group.size === best.size && Math.min(...group) < Math.min(...best))
    )
      best = group;
  return best;
}

/**
 * Keep only the **largest walk-connected component** of a candidate set, and
 * report the rest as dropped. A planner that receives a disconnected candidate
 * set (two groups with no `≤ maxLinkMeters` chain between them — e.g. across a
 * river/motorway) can't route them into one foot loop: the OSRM leg between the
 * groups is `null`, which poisons the tour length (∞) and triggers a runaway
 * over-trim. Pre-filtering to one component up front prevents that; the dropped
 * minority is surfaced as `unreachable` (FR-T13).
 *
 * `metersMatrix` is indexed like `ids` (`metersMatrix[i][j]` = `ids[i]→ids[j]`,
 * `null` when OSRM couldn't route it).
 */
export function largestConnectedComponent(
  ids: readonly number[],
  metersMatrix: readonly (readonly (number | null)[])[],
  maxLinkMeters: number,
): { keptIds: number[]; droppedIds: number[] } {
  const linked = linkedOnFoot(
    ids,
    (i, j) => metersMatrix[i]?.[j],
    maxLinkMeters,
  );
  const keep = largestOf(linkedGroups(ids, linked));
  return {
    keptIds: ids.filter((id) => keep.has(id)),
    droppedIds: ids.filter((id) => !keep.has(id)),
  };
}
