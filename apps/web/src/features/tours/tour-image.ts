// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { PlanResult } from "@gctp/shared/tours";
import type * as maplibregl from "maplibre-gl";
import { saveTourPreview } from "../../lib/api.js";
import { captureMapSnapshot } from "../../lib/map-snapshot.js";

/** What the map draws of a route: its line, its stops in order, its parking. */
const drawn = (plan: PlanResult): string =>
  JSON.stringify([
    plan.polyline.coordinates,
    plan.orderedCacheIds,
    plan.parking.point.coordinates,
  ]);

/**
 * Make the small image of a saved tour from the map and store it (FR-W4); true
 * when that worked. Only while the map shows exactly the tour's saved route: a
 * save and a slow background take seconds, in which the user can replan or open
 * another tour. Without an image the next opening makes one.
 */
export async function storeTourImage(
  map: maplibregl.Map,
  tour: { id: string; plan: PlanResult },
  /** The route on the map now, with the user's edits; null when there is none. */
  shownRoute: () => PlanResult | null,
  opts: { awaitNextIdle?: boolean } = {},
): Promise<boolean> {
  const saved = drawn(tour.plan);
  const isShown = (): boolean => {
    const shown = shownRoute();
    return shown !== null && drawn(shown) === saved;
  };
  const image = await captureMapSnapshot(map, { ...opts, onlyIf: isShown });
  if (!image || !isShown()) return false;
  try {
    await saveTourPreview(tour.id, image);
    return true;
  } catch {
    return false;
  }
}
