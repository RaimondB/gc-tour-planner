// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type MouseEvent,
} from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Footprints, LocateFixed } from "lucide-react";
import {
  ShareRefusal,
  tourDone,
  tourNeedsUpdate,
  type SavedTourSummary,
} from "@gctp/shared/tours";
import { haversineMeters } from "@gctp/shared/geo";
import {
  ApiError,
  deleteTour,
  errorDetails,
  getTour,
  listTours,
  fetchWalkOutings,
  renameTour,
  shareTour,
  tourPreviewUrl,
  unshareTour,
} from "../../lib/api.js";
import { withAnswerLimit } from "../../lib/answer-limit.js";
import {
  tourEdited,
  TOURS_KEY,
  toursChanged,
  WALK_OUTINGS_KEY,
} from "../../lib/refresh.js";
import { cacheTourDetail, pruneCachedTours } from "../../lib/tour-cache.js";
import { OfflineBadge } from "../shell/OfflineBadge.js";
import { useOnline, useTimesBack } from "../shell/ConnectivityProvider.js";
import { useLocation } from "../location/LocationProvider.js";
import { usePlanningSession } from "../planning/PlanningSessionProvider.js";
import { ImportWalkDialog } from "../activities/ImportWalkDialog.js";
import { outingLine } from "../activities/walk-format.js";
import { OFFLINE_MAP } from "../saved-map/map-texts.js";
import { useToursWithMap } from "../saved-map/SavedMapProvider.js";
import { useListChoice, type Show } from "./list-choice.js";
import { TourRow, type TourAction } from "./TourRow.js";

/** Compact "X away" for the distance-from-me badge. */
function away(meters: number): string {
  return meters < 950
    ? `${Math.round(meters / 10) * 10} m away`
    : `${(meters / 1000).toFixed(1)} km away`;
}

/** Copy a share URL to the clipboard, falling back to a prompt the user can
 *  copy from manually (clipboard API is unavailable on insecure origins). */
async function copyShareLink(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
    window.alert("Share link copied to clipboard.");
  } catch {
    window.prompt("Copy this share link:", url);
  }
}

/**
 * What to say when the server refuses to share a tour for what it holds
 * (ADR-0022 point 8); null for every other error.
 */
function shareRefusalText(err: unknown, isShared: boolean): string | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  switch (ShareRefusal.safeParse(errorDetails(err).code).data) {
    case "hidden_cache_type":
      return isShared
        ? "The link to this tour no longer works, because it has a mystery, multi or similar cache."
        : "Tours with a mystery, multi or similar cache can’t be shared, because finding the location is part of the game.";
    case "missing_cache":
      return "This tour can’t be shared, because one of its caches is missing.";
    default:
      return null;
  }
}

/**
 * Protected `/tours` route (M6-γ, FR-P2). Lists the caller's saved tours and
 * lets them open one (rehydrates the planner without replanning), rename, or
 * delete. List/mutations are owner-scoped server-side; a cross-tenant id 404s.
 */
export function MyToursPage(): JSX.Element {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const online = useOnline();
  const location = useLocation();
  const { openTour, tourRenamed, tourDeleted } = usePlanningSession();
  // Import a walk (ADR-0044): `null` tour = pick the tour from the walk.
  const [walkImport, setWalkImport] = useState<{
    tour: { id: string; name: string } | null;
  } | null>(null);
  const toursQuery = useQuery({
    queryKey: TOURS_KEY,
    queryFn: () => listTours(),
  });

  // Distance from the user to each tour's start (client-side; position never
  // leaves the device). undefined when location is off / no fix yet.
  const here = location.position;
  const distanceTo = (t: SavedTourSummary): string | undefined =>
    here ? away(haversineMeters(here, t.startPoint.coordinates)) : undefined;

  const withMap = useToursWithMap();
  /** The tours of each choice in Show. */
  const choices = useMemo(() => {
    const all = toursQuery.data;
    return (
      all && {
        all,
        // Done = walked, or every cache found (ADR-0057).
        done: all.filter(tourDone),
        todo: all.filter((t) => !tourDone(t)),
        update: all.filter(tourNeedsUpdate),
        map: withMap && all.filter((t) => withMap.has(t.id)),
      }
    );
  }, [toursQuery.data, withMap]);
  const count = (show: Show) => choices?.[show]?.length ?? 0;
  const { sort, show, setSort, setShow } = useListChoice(
    choices && {
      all: choices.all.length,
      done: choices.done.length,
      todo: choices.todo.length,
      update: choices.update.length,
      map: choices.map?.length,
    },
  );

  // Only while location is on: a remembered choice doesn't turn it on.
  const nearest =
    sort === "nearest" &&
    location.enabled &&
    location.status !== "denied" &&
    location.status !== "unavailable";
  /** Not the live position: rows would move while the user walks. */
  const [sortedFrom, setSortedFrom] = useState(here);
  if (nearest && !sortedFrom && here) setSortedFrom(here);
  // The server returns newest-first; "nearest" re-sorts by distance client-side.
  const sortedTours = useMemo(() => {
    const list = choices?.[show] ?? [];
    if (!nearest || !sortedFrom) return list;
    return [...list].sort(
      (a, b) =>
        haversineMeters(sortedFrom, a.startPoint.coordinates) -
        haversineMeters(sortedFrom, b.startPoint.coordinates),
    );
  }, [choices, show, nearest, sortedFrom]);
  // How each walked tour's latest outing went (found / not found / skipped).
  const outingsQuery = useQuery({
    queryKey: WALK_OUTINGS_KEY,
    queryFn: () => fetchWalkOutings(),
    enabled: online && count("done") > 0,
  });
  const outingOf = useMemo(
    () =>
      new Map((outingsQuery.data ?? []).map((o) => [o.tourId, outingLine(o)])),
    [outingsQuery.data],
  );

  // Warm the offline store: while online, fetch each listed tour's full detail
  // into IndexedDB (and prime its snapshot in the SW cache) so ANY listed tour
  // opens — and renders — offline later, not just ones opened online first
  // (FR-W3). Best-effort; failures are ignored. The ref skips ids already warmed
  // this session. Also prune the store down to the current list so deleted tours
  // don't linger offline.
  const prefetchedRef = useRef<Set<string>>(new Set());
  const tours = toursQuery.data;
  useEffect(() => {
    if (!online || !tours) return;
    void pruneCachedTours(tours.map((t) => t.id));
    for (const tour of tours) {
      if (prefetchedRef.current.has(tour.id)) continue;
      prefetchedRef.current.add(tour.id);
      void getTour(tour.id)
        .then((detail) => cacheTourDetail(detail))
        .catch(() => {});
      if (tour.hasPreview) {
        const img = new Image();
        img.src = tourPreviewUrl(tour.id);
      }
    }
  }, [online, tours]);

  /** The change that failed last, shown in its tour until the next one. */
  const [failed, setFailed] = useState<{
    id: string;
    text: string;
    /** Refused for what the tour holds: trying again gives the same. */
    final?: boolean;
    /** The list shows that the server did it after all. */
    isDone?: (tour: SavedTourSummary) => boolean;
  } | null>(null);
  const clearFailed = () => setFailed(null);
  const hasFailed = (tour: SavedTourSummary) =>
    failed?.id === tour.id && !failed.isDone?.(tour);
  const failedText = (tour: SavedTourSummary) =>
    failed && hasFailed(tour)
      ? failed.text + (online && !failed.final ? " Retry." : "")
      : undefined;
  // The server may have done it, and only its answer was lost. Without a
  // connection the list can't tell, so again when that is back.
  const timesBack = useTimesBack();
  useEffect(() => {
    if (!failed) return;
    void toursChanged(qc, failed.id);
  }, [qc, failed, timesBack]);

  const renameMutation = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      withAnswerLimit((signal) => renameTour(id, name, signal)),
    onMutate: clearFailed,
    onError: (_, { id, name }) =>
      setFailed({
        id,
        text: "Rename failed.",
        isDone: (tour) => tour.name === name,
      }),
    onSuccess: (renamed) => tourRenamed(renamed.id, renamed.name),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      withAnswerLimit((signal) => deleteTour(id, signal)),
    onMutate: clearFailed,
    onError: (_, id) => setFailed({ id, text: "Delete failed." }),
    onSuccess: (_, id) => tourDeleted(id),
  });

  // Share: mint (idempotent) → show the badge → copy the absolute link. The API
  // returns a client-relative path; we build the URL from the current origin so
  // the server never needs to know its public hostname.
  const shareMutation = useMutation({
    mutationFn: ({ id }: SavedTourSummary) =>
      withAnswerLimit((signal) => shareTour(id, signal)),
    onMutate: clearFailed,
    onError: (err, { id, isShared }) => {
      const refusal = shareRefusalText(err, isShared);
      setFailed(
        refusal
          ? { id, text: refusal, final: true }
          : { id, text: "Share failed." },
      );
    },
    onSuccess: async (res, { id }) => {
      tourEdited(qc, id, { isShared: true });
      await copyShareLink(`${window.location.origin}${res.path}`);
    },
  });

  const unshareMutation = useMutation({
    mutationFn: (id: string) =>
      withAnswerLimit((signal) => unshareTour(id, signal)),
    onMutate: clearFailed,
    onError: (_, id) =>
      setFailed({
        id,
        text: "Stop sharing failed.",
        isDone: (tour) => !tour.isShared,
      }),
    onSuccess: (_, id) => tourEdited(qc, id, { isShared: false }),
  });

  const onShare = (tour: SavedTourSummary) => {
    if (!shareMutation.isPending) shareMutation.mutate(tour);
  };

  const onUnshare = (tour: SavedTourSummary) => {
    if (unshareMutation.isPending) return;
    if (
      window.confirm(
        `Revoke the share link for "${tour.name}"? The old link will stop working.`,
      )
    ) {
      unshareMutation.mutate(tour.id);
    }
  };

  const rows = useRef<HTMLUListElement>(null);
  const shownChoice = useRef<HTMLButtonElement>(null);
  const rowTakenAwayAt = useRef(-Infinity);
  /** The second tap of a double tap on Remove lands on the row that moved up. */
  const ignoreSecondTap = (e: MouseEvent) => {
    const byKeyboard = e.detail === 0;
    if (byKeyboard || performance.now() - rowTakenAwayAt.current > 500) return;
    e.preventDefault();
    e.stopPropagation();
  };
  /**
   * The map of this tour is being removed. The keyboard focus stays in the list
   * when that takes away the row, or offline its only map button.
   */
  const keepFocus = (tour: SavedTourSummary) => {
    if (show === "map") rowTakenAwayAt.current = performance.now();
    if (show !== "map" && online) return;
    const all = rows.current?.children;
    const i = sortedTours.indexOf(tour);
    const row = show === "map" ? (all?.[i + 1] ?? all?.[i - 1]) : all?.[i];
    const target =
      row?.querySelector<HTMLElement>(".primary") ?? shownChoice.current;
    target?.focus({ preventScroll: true });
  };

  const onOpen = (tour: SavedTourSummary) => {
    // Set the open tour in the shared session (survives the route change — the
    // provider lives above the router), then go to the planner which renders it
    // from the stored plan (no replan, no router-state round-trip). See App.tsx.
    openTour(tour.id);
    void navigate({ to: "/" });
  };

  const onRename = (tour: SavedTourSummary) => {
    const next = window.prompt("Rename tour", tour.name)?.trim();
    if (next && next !== tour.name)
      renameMutation.mutate({ id: tour.id, name: next });
  };

  const onDelete = (tour: SavedTourSummary) => {
    if (deleteMutation.isPending) return;
    const walks =
      tour.walkCount === 0
        ? ""
        : ` and its ${tour.walkCount === 1 ? "walk" : `${tour.walkCount} walks`}`;
    if (
      window.confirm(
        `Delete "${tour.name}"${walks}? This can't be undone.` +
          (tour.walkCount > 0
            ? " Walks from Garmin Connect won't be imported again."
            : ""),
      )
    ) {
      deleteMutation.mutate(tour.id);
    }
  };

  const actions: Record<TourAction, (tour: SavedTourSummary) => void> = {
    open: onOpen,
    share: onShare,
    unshare: onUnshare,
    importWalk: ({ id, name }) => setWalkImport({ tour: { id, name } }),
    rename: onRename,
    delete: onDelete,
    mapGoes: keepFocus,
  };
  // Always the same function, so that a row is only drawn again for its own tour.
  const latestActions = useRef(actions);
  useLayoutEffect(() => {
    latestActions.current = actions;
  });
  const onAction = useCallback(
    (action: TourAction, tour: SavedTourSummary) =>
      latestActions.current[action](tour),
    [],
  );

  return (
    <div className="tours-page">
      <header className="tours-page__header">
        <div className="tours-page__intro">
          <h1>My tours</h1>
          <p>Saved closed-loop tours. Open one to re-render it on the map.</p>
        </div>
        <div className="tours-page__header-actions">
          <OfflineBadge />
          <button
            type="button"
            className="tours-page__import-walk secondary"
            onClick={() => setWalkImport({ tour: null })}
            disabled={!online}
            title={
              online
                ? "Import a recorded walk (GPX) — it finds the tour you walked"
                : "Importing needs a connection."
            }
          >
            <Footprints size={16} aria-hidden="true" /> Import a walk
          </button>
          <Link to="/" className="tours-page__back">
            ← Back to planner
          </Link>
        </div>
      </header>

      {toursQuery.isPending && <p className="muted">Loading…</p>}
      {/* One message at a time: a failed change loads the list again too. */}
      {toursQuery.isError && !sortedTours.some(hasFailed) && (
        <p className="auth-error" role="alert">
          Loading your tours failed. Retry.
        </p>
      )}

      {toursQuery.data && toursQuery.data.length === 0 && (
        <div className="tours-empty">
          <p>No saved tours yet.</p>
          <p className="muted">
            Plan a tour, then use “Save tour” to keep it here.
          </p>
        </div>
      )}

      {toursQuery.data && toursQuery.data.length > 0 && (
        <>
          <div className="tours-sort">
            <span className="tours-sort__label">Sort</span>
            <button
              type="button"
              aria-pressed={!nearest}
              className={`tours-sort__btn${nearest ? "" : " tours-sort__btn--on"}`}
              onClick={() => setSort("recent")}
            >
              Recent
            </button>
            <button
              type="button"
              aria-pressed={nearest}
              className={`tours-sort__btn${nearest ? " tours-sort__btn--on" : ""}`}
              onClick={() => {
                setSort("nearest");
                setSortedFrom(here);
                if (!here) location.enable();
              }}
              disabled={
                location.status === "denied" ||
                location.status === "unavailable"
              }
              title={
                here
                  ? "Sort by distance from your location"
                  : "Turn on your location to sort by nearest"
              }
            >
              <LocateFixed size={14} aria-hidden="true" /> Nearest
            </button>
            <span className="tours-sort__label" role="status">
              {nearest && !sortedFrom && "Finding your position…"}
            </span>
          </div>
          <div className="tours-sort" role="group" aria-label="Show">
            <span className="tours-sort__label">Show</span>
            {(
              [
                ["all", "All"],
                ["done", "Done"],
                ["todo", "To do"],
                ["update", "Needs update"],
                ["map", OFFLINE_MAP],
              ] as const
            )
              // These two only when there is something to find with them.
              .filter(
                ([value]) =>
                  (value !== "update" && value !== "map") ||
                  count(value) > 0 ||
                  show === value,
              )
              .map(([value, label]) => (
                <button
                  key={value}
                  ref={show === value ? shownChoice : undefined}
                  type="button"
                  aria-pressed={show === value}
                  className={`tours-sort__btn${show === value ? " tours-sort__btn--on" : ""}`}
                  onClick={() => setShow(value)}
                >
                  {label} ({count(value)})
                </button>
              ))}
          </div>
          {sortedTours.length === 0 && (
            <p className="muted tours-empty">
              {show === "done"
                ? "None of your tours is done yet."
                : show === "update"
                  ? "All caches in your tours are still there."
                  : show === "map"
                    ? "No tour has an offline map."
                    : "Every tour is done."}
            </p>
          )}
          <ul
            className="tours-list"
            ref={rows}
            onClickCapture={ignoreSecondTap}
          >
            {sortedTours.map((tour) => (
              <TourRow
                key={tour.id}
                tour={tour}
                hasMap={withMap?.has(tour.id)}
                distance={distanceTo(tour)}
                outing={outingOf.get(tour.id)}
                failed={failedText(tour)}
                online={online}
                sharing={shareMutation.isPending}
                unsharing={unshareMutation.isPending}
                deleting={deleteMutation.isPending}
                onAction={onAction}
              />
            ))}
          </ul>
        </>
      )}
      {walkImport && (
        <ImportWalkDialog
          tour={walkImport.tour}
          onClose={() => setWalkImport(null)}
        />
      )}
    </div>
  );
}
