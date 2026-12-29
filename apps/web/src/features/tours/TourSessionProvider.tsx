// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CacheSummaryDTO } from "@gctp/shared/caches";
import {
  tourWithFinds,
  type PlanResult,
  type SavedTourDetail,
} from "@gctp/shared/tours";
import { getTour } from "../../lib/api.js";
import { useAccountState } from "../../lib/persistent-state.js";
import { tourEdited, tourKey, tourRemoved } from "../../lib/refresh.js";
import { deleteMapOfDeletedTour } from "../../lib/saved-map-store.js";
import { cacheTourDetail, readCachedTourDetail } from "../../lib/tour-cache.js";
import { useFinds } from "../finds/FindsProvider.js";
import { tourCachesToSummaries } from "./saved-tour-view.js";
import { useOnline } from "../shell/ConnectivityProvider.js";

/**
 * Single source of truth for "the currently-open saved tour" (FR-W3). Replaces
 * the tangle of `planResult`/`openedTour`/`tourCaches`/`persistedTourId` state
 * and the three racing mount effects that previously lived in `App.tsx`.
 *
 * - **Which tour** is a single persisted pointer (`opened-tour-id` in
 *   localStorage, for the account), written on the *intent* to open — so a slow/failed fetch can
 *   never leave it pointing at the previous tour (the "wrong tour resumes" bug).
 * - **The data** comes from React Query (`tourKey(id)`, the online/dedup cache)
 *   with a durable IndexedDB mirror underneath, so resume / switch renders
 *   instantly offline without depending on the service-worker HTTP cache.
 * - Opening = `openTour(id)`. Everything else (planResult, marker snapshots) is
 *   *derived* from the resolved detail, which includes finds not sent yet.
 */
interface TourSessionValue {
  /** The open saved-tour id, or null when none is open. */
  openTourId: string | null;
  /** The resolved tour (fresh server copy, else the durable offline copy). */
  detail: SavedTourDetail | null;
  /** The route/plan to render — `detail.plan`. */
  planResult: PlanResult | null;
  /** Map-ready cache markers from the stored snapshots. */
  tourCaches: readonly CacheSummaryDTO[] | null;
  isLoading: boolean;
  /** Set only when the open failed and there's no copy to fall back on. */
  error: string | null;
  /** Pages use `openTour` of `usePlanningSession`: opening ends an unsaved tour. */
  openTour: (id: string) => void;
  closeTour: () => void;
  /** A tour got another name: the open copy and every list follow. */
  tourRenamed: (id: string, name: string) => void;
  /** A tour is gone: it doesn't stay open, nor in any list, nor does its map. */
  tourDeleted: (id: string) => void;
  /** Its image was uploaded in the background (FR-W4 backfill). */
  markPreviewCaptured: (id: string) => void;
}

const TourSessionContext = createContext<TourSessionValue | null>(null);

export function TourSessionProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const qc = useQueryClient();
  const online = useOnline();
  const [openTourId, setOpenTourId] = useAccountState<string | null>(
    "opened-tour-id",
    null,
  );

  // The durable offline copy for the open id. Cleared the instant the id
  // changes (no stale previous-tour flash) and reloaded from IndexedDB.
  const [idbDetail, setIdbDetail] = useState<SavedTourDetail | null>(null);
  /** The tour whose offline copy was looked up, whether there is one or not. */
  const [lookedUpId, setLookedUpId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setIdbDetail(null);
    setLookedUpId(null);
    if (!openTourId) return;
    void readCachedTourDetail(openTourId).then((d) => {
      if (cancelled) return;
      if (d) setIdbDetail(d);
      setLookedUpId(openTourId);
    });
    return () => {
      cancelled = true;
    };
  }, [openTourId]);

  const detailQuery = useQuery({
    queryKey: tourKey(openTourId),
    queryFn: () => getTour(openTourId as string),
    enabled: openTourId != null,
    // The detail is heavy (~hundreds of KB) and must stay put while open; the
    // global 60s gcTime would otherwise evict it.
    staleTime: Infinity,
    gcTime: Infinity,
    // Offline the request fails instead of waiting for a connection: only then
    // is it clear that the tour can't be opened. Back online it tries again.
    networkMode: "always",
    refetchOnReconnect: true,
    // Opening fails at once (the offline copy takes over). A refresh of a tour
    // already on screen, e.g. after marking a find, retries: nothing else
    // would tell the user that the map is behind.
    retry: (failures) =>
      failures < 3 && qc.getQueryData(tourKey(openTourId)) !== undefined,
  });

  // Mirror the fresh server copy into IndexedDB so it's there offline next time.
  const fresh = detailQuery.data;
  useEffect(() => {
    if (fresh) void cacheTourDetail(fresh);
  }, [fresh]);

  // Prefer the fresh copy; fall back to the durable copy offline. The id guard
  // prevents a previous tour's IndexedDB copy from rendering during a switch.
  const stored =
    detailQuery.data ??
    (idbDetail && idbDetail.id === openTourId ? idbDetail : null);
  // With the finds the server doesn't have yet, or has but this copy doesn't.
  const { shown: newFinds } = useFinds();
  const detail = useMemo(
    () => stored && tourWithFinds(stored, newFinds),
    [stored, newFinds],
  );

  const openTour = useCallback(
    (id: string) => setOpenTourId(id),
    [setOpenTourId],
  );
  const closeTour = useCallback(() => setOpenTourId(null), [setOpenTourId]);

  const tourRenamed = useCallback(
    (id: string, name: string) => {
      setIdbDetail((d) => (d && d.id === id ? { ...d, name } : d));
      tourEdited(qc, id, { name });
    },
    [qc],
  );
  const tourDeleted = useCallback(
    (id: string) => {
      setOpenTourId((open) => (open === id ? null : open));
      tourRemoved(qc, id);
      void deleteMapOfDeletedTour(id);
    },
    [qc, setOpenTourId],
  );

  const markPreviewCaptured = useCallback(
    (id: string) => {
      tourEdited(qc, id, { hasPreview: true });
      setIdbDetail((d) => (d && d.id === id ? { ...d, hasPreview: true } : d));
    },
    [qc],
  );

  const tourCaches = useMemo(
    () =>
      detail
        ? tourCachesToSummaries(detail.plan.caches, detail.foundCacheIds)
        : null,
    [detail],
  );
  const error =
    !detail && detailQuery.isError && lookedUpId === openTourId
      ? online
        ? "Couldn’t open that tour. Try again."
        : "This tour isn’t available offline — open it once while online to download it."
      : null;

  const value = useMemo<TourSessionValue>(
    () => ({
      openTourId,
      detail,
      planResult: detail?.plan ?? null,
      tourCaches,
      isLoading: detailQuery.isLoading,
      error,
      openTour,
      closeTour,
      tourRenamed,
      tourDeleted,
      markPreviewCaptured,
    }),
    [
      openTourId,
      detail,
      tourCaches,
      detailQuery.isLoading,
      error,
      openTour,
      closeTour,
      tourRenamed,
      tourDeleted,
      markPreviewCaptured,
    ],
  );

  return (
    <TourSessionContext.Provider value={value}>
      {children}
    </TourSessionContext.Provider>
  );
}

export function useTourSession(): TourSessionValue {
  const ctx = useContext(TourSessionContext);
  if (!ctx) {
    throw new Error("useTourSession must be used within a TourSessionProvider");
  }
  return ctx;
}
