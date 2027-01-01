// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from "react";
import type { PlanResult } from "@gctp/shared/tours";
import type * as maplibregl from "maplibre-gl";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { useTourSession } from "../tours/TourSessionProvider.js";
import { storeTourImage } from "./tour-image.js";

/**
 * Backfill a missing snapshot for a freshly opened tour (saved before FR-W4 or
 * whose capture failed). Online only — offline has no fresh tiles. Once per
 * opening; updates the session's cached `hasPreview`.
 *
 * For the map page itself: in a part that goes away with a step, the image
 * would be lost when the user goes to another step meanwhile. Both functions
 * must stay the same between renders, or the image is started again each time.
 */
export function useMissingImage(
  readMap: () => maplibregl.Map | null,
  readShownRoute: () => PlanResult | null,
): void {
  const online = useOnline();
  const { detail: openedDetail, markPreviewCaptured } = useTourSession();
  const withoutPreview =
    openedDetail && !openedDetail.hasPreview && online ? openedDetail : null;
  const withoutPreviewId = withoutPreview?.id;
  const withoutPreviewPlan = withoutPreview?.plan;
  useEffect(() => {
    const map = readMap();
    if (!withoutPreviewId || !withoutPreviewPlan || !map) return;
    let current = true;
    void storeTourImage(
      map,
      { id: withoutPreviewId, plan: withoutPreviewPlan },
      () => (current ? readShownRoute() : null),
      { awaitNextIdle: true },
    ).then((stored) => {
      if (stored) markPreviewCaptured(withoutPreviewId);
    });
    return () => {
      current = false;
    };
  }, [
    withoutPreviewId,
    withoutPreviewPlan,
    markPreviewCaptured,
    readMap,
    readShownRoute,
  ]);
}
