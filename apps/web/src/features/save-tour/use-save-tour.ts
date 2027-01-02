// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type {
  PlanResult,
  SavedTourDetail,
  SavedTourSummary,
} from "@gctp/shared/tours";
import type * as maplibregl from "maplibre-gl";
import { ApiError, saveTour, updateTour } from "../../lib/api.js";
import {
  applyLegEdits,
  planSignature,
  prunePlanEditKeys,
  type LegPicks,
} from "../../lib/persistent-state.js";
import { suggestTourName } from "../../lib/tour-filename.js";
import { usePlanningSession } from "../planning/PlanningSessionProvider.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { storeTourImage } from "./tour-image.js";

const summaryOf = (
  detail: SavedTourDetail,
  hasPreview: boolean,
): SavedTourSummary => ({
  id: detail.id,
  name: detail.name,
  totalMeters: detail.totalMeters,
  totalSeconds: detail.totalSeconds,
  cacheCount: detail.cacheCount,
  isShared: detail.isShared,
  hasPreview,
  startPoint: detail.startPoint,
  origin: detail.origin,
  walkCount: detail.walkCount,
  walkedDays: detail.walkedDays,
  lastWalkedAt: detail.lastWalkedAt,
  unavailableCaches: detail.unavailableCaches,
  foundCount: detail.foundCount,
  stillToFind: detail.stillToFind,
  createdAt: detail.createdAt,
});

export interface TourSaving {
  /** For a moment after the changes were saved. */
  justSaved: boolean;
  onSaveNew: () => Promise<void>;
  onSaveChanges: () => Promise<void>;
}

/**
 * Save tour (M6-γ FR-P1, M6 FR-P2.4).
 * A single awaited sequence shared by create / overwrite / copy so the save
 * is deterministic: the tour is persisted, its preview captured + uploaded,
 * and the My Tours cache reconciled — all BEFORE we navigate. No fire-and-
 * forget preview race, and the list row + thumbnail are present on arrival.
 *
 * How far a save is and whether it failed outlive the map page, so those are in
 * `PlanningSessionProvider`.
 */
export function useSaveTour({
  planResult,
  legPicks,
  readMap,
  readShownRoute,
}: {
  planResult: PlanResult | null;
  /** The user's edits of the plan's legs. */
  legPicks: LegPicks;
  readMap: () => maplibregl.Map | null;
  /** The route the map draws now, with the user's edits of its legs. */
  readShownRoute: () => PlanResult | null;
}): TourSaving {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const online = useOnline();
  const { editingTour, saving, setSaving, setFailedSave, savedAsNew } =
    usePlanningSession();

  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => {
    if (!justSaved) return;
    const t = window.setTimeout(() => setJustSaved(false), 2500);
    return () => window.clearTimeout(t);
  }, [justSaved]);

  /** The saved tour's id, or null when it wasn't saved. */
  const persistTour = useCallback(
    async (
      target: { id: string; name: string } | null,
      name: string,
    ): Promise<string | null> => {
      if (!planResult) return null;
      // Bake the user's per-leg edits (alt/via picks) into what gets stored so a
      // reopened tour re-renders them (FR-P2.4 / FR-E2..E5).
      const plan = applyLegEdits(planResult, legPicks);
      setJustSaved(false);
      setFailedSave(null);
      setSaving("saving");
      try {
        const detail = target
          ? await updateTour(target.id, { name, plan })
          : await saveTour({ name, plan });

        // Capture + upload the preview while the map is still mounted (FR-W4).
        // Best-effort: a failed/blocked capture must not fail the save.
        setSaving("preview");
        const map = readMap();
        const hasPreview =
          (map !== null &&
            (await storeTourImage(map, detail, readShownRoute))) ||
          detail.hasPreview;

        // Make My Tours deterministic: optimistically upsert the summary +
        // cache the detail, then await the reconcile so the list is correct the
        // instant the user lands on it (no missing-row flicker, no late thumb).
        const summary = summaryOf(detail, hasPreview);
        queryClient.setQueryData<SavedTourSummary[]>(["tours"], (old) => [
          summary,
          ...(old ?? []).filter((t) => t.id !== detail.id),
        ]);
        queryClient.setQueryData(["tour", detail.id], {
          ...detail,
          hasPreview,
        });
        await queryClient.invalidateQueries({ queryKey: ["tours"] });
        // Refresh the planner-map footprints layer with the new/edited loop.
        await queryClient.invalidateQueries({ queryKey: ["tour-footprints"] });
        if (target) {
          await queryClient.invalidateQueries({
            queryKey: ["tour", target.id],
          });
        }
        // The stored plan carries the baked edits, so the new signature's edit
        // keys are redundant — drop them so a reopen renders cleanly.
        prunePlanEditKeys(planSignature(plan));
        return detail.id;
      } catch (err) {
        const gone =
          target !== null && err instanceof ApiError && err.status === 404;
        setFailedSave({ plan: planResult, reason: gone ? "gone" : "other" });
        return null;
      } finally {
        setSaving(null);
      }
    },
    [
      planResult,
      legPicks,
      readMap,
      readShownRoute,
      queryClient,
      setSaving,
      setFailedSave,
    ],
  );

  // Save as a brand-new tour (POST) — first save, or an explicit copy.
  const onSaveNew = useCallback(async () => {
    if (!planResult || saving || !online) return;
    // Pre-fill an editable suggestion: "<name> (copy)" for a copy, else a
    // recognisable place·distance·caches default the user can accept or tweak.
    const suggested = editingTour
      ? `${editingTour.name} (copy)`
      : suggestTourName(planResult);
    const name = window.prompt("Name this tour", suggested)?.trim();
    if (!name) return;
    const id = await persistTour(null, name);
    if (id === null) return;
    savedAsNew(planResult, id);
    // Whatever My Tours showed last, the new tour is in sight.
    void navigate({ to: "/tours", search: { show: "all" } });
  }, [
    planResult,
    saving,
    online,
    editingTour,
    persistTour,
    savedAsNew,
    navigate,
  ]);

  // Overwrite the tour being edited (PUT), keeping its name. Stays on the tour
  // view with a transient "Saved ✓" — the user is mid-edit, not done browsing.
  const onSaveChanges = useCallback(async () => {
    if (!planResult || saving || !online || !editingTour) return;
    if ((await persistTour(editingTour, editingTour.name)) !== null)
      setJustSaved(true);
  }, [planResult, saving, online, editingTour, persistTour]);

  return { justSaved, onSaveNew, onSaveChanges };
}
