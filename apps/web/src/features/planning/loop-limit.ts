// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  MAX_LOOP_CACHES,
  type AugmentClusterResult,
  type PlanResult,
} from "@gctp/shared/tours";

/**
 * What the user reads about the most caches one tour holds (FR-T3). The server
 * plans the ones nearest the centre of a larger set.
 */

const TOUR_HOLDS = `a tour holds up to ${MAX_LOOP_CACHES}`;

const s = (n: number) => (n === 1 ? "" : "s");

export function planClusterLabel(rank: number, count: number): string {
  const caches =
    count > MAX_LOOP_CACHES
      ? `up to ${MAX_LOOP_CACHES} caches`
      : `${count} caches`;
  return `Plan cluster #${rank} (${caches})`;
}

export function planSetLabel(count: number): string {
  return count > MAX_LOOP_CACHES
    ? `Plan this set (up to ${MAX_LOOP_CACHES} caches)`
    : `Plan this set (${count})`;
}

/** The note by the button that plans `count` caches; null when all of them fit. */
export function overLimitNote(
  count: number,
  what: "cluster" | "set",
): string | null {
  if (count <= MAX_LOOP_CACHES) return null;
  const note = `${count} caches. A tour holds up to ${MAX_LOOP_CACHES}, so the ones nearest the centre are planned.`;
  return what === "cluster" ? `${note} Draw an area to choose yourself.` : note;
}

/** Why Add Adventure Labs is off for a cluster of `count`; null when it's on. */
export function noRoomForLabs(count: number): string | null {
  return count >= MAX_LOOP_CACHES
    ? `No room for Adventure Labs: ${TOUR_HOLDS} caches.`
    : null;
}

/** What Add Adventure Labs did. */
export function addedLabsText(
  res: Pick<AugmentClusterResult, "added" | "skipped" | "skippedOverLimit">,
): string {
  const tooMany = res.skippedOverLimit;
  const notConnected = res.skipped - tooMany;
  return [
    res.added > 0
      ? `Added ${res.added} stage${s(res.added)}.`
      : "No nearby labs added.",
    notConnected > 0 &&
      `${notConnected} nearby adventure${s(notConnected)} didn't connect to this cluster.`,
    tooMany > 0 &&
      `${tooMany} nearby adventure${s(tooMany)} didn't fit: ${TOUR_HOLDS} caches.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** How many caches the plan left out over the limit; null when none. */
export function leftOutOverLimit(
  plan: Pick<PlanResult, "droppedCaches">,
): string | null {
  const n = plan.droppedCaches.filter(
    (d) => d.reason === "candidate-cap",
  ).length;
  return n > 0
    ? `${n} cache${s(n)} left out, because ${TOUR_HOLDS}. Select a gray ✕ marker for details.`
    : null;
}
