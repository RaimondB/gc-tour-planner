// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Footprints,
  ImageOff,
  Link2,
  Link2Off,
  LocateFixed,
  Navigation,
  Pencil,
  Share2,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  ShareRefusal,
  tourAllFound,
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
import { parkingNavTarget } from "../../lib/maps.js";
import { formatMinutes } from "../../lib/duration.js";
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
import { TourMapLine } from "../saved-map/TourMapLine.js";
import {
  deadCachesLabel,
  disabledCachesLabel,
} from "../tours/unavailable-caches.js";

function km(meters: number): string {
  return `${(meters / 1000).toFixed(1)} km`;
}

/** Compact "X away" for the distance-from-me badge. */
function away(meters: number): string {
  return meters < 950
    ? `${Math.round(meters / 10) * 10} m away`
    : `${(meters / 1000).toFixed(1)} km away`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString();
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
/**
 * `/tours?walked=yes|no`: only walked / not walked tours; `?update=1`: only
 * the tours that need an update (ADR-0056); absent = all.
 */
export interface ToursSearch {
  walked?: "yes" | "no";
  update?: 1;
}
type WalkedFilter = "all" | "yes" | "no" | "update" | "map";

export function MyToursPage(): JSX.Element {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const online = useOnline();
  const location = useLocation();
  const { openTour, tourRenamed, tourDeleted } = usePlanningSession();
  const [sortMode, setSortMode] = useState<"recent" | "nearest">("recent");
  // Walked / not walked / all — in the URL, so it survives opening a tour.
  const search: ToursSearch = useSearch({ strict: false });
  const [walked, setWalked] = useState<WalkedFilter>(
    search.update ? "update" : (search.walked ?? "all"),
  );
  const showWalked = (next: WalkedFilter) => {
    setWalked(next);
    void navigate({
      to: "/tours",
      search:
        next === "update"
          ? { update: 1 }
          : next === "yes" || next === "no"
            ? { walked: next }
            : {},
      replace: true,
    });
  };
  // Import a walk (ADR-0044): `null` tour = pick the tour from the walk.
  const [walkImport, setWalkImport] = useState<{
    tour: { id: string; name: string } | null;
  } | null>(null);
  const toursQuery = useQuery({
    queryKey: TOURS_KEY,
    queryFn: () => listTours(),
  });

  // Distance from the user to each tour's start (client-side; position never
  // leaves the device). null when location is off / no fix yet.
  const here = location.position;
  const distanceTo = (t: SavedTourSummary): number | null =>
    here ? haversineMeters(here, t.startPoint.coordinates) : null;

  const withMap = useToursWithMap();
  // The server returns newest-first; "nearest" re-sorts by distance client-side.
  const sortedTours = useMemo(() => {
    const list = (toursQuery.data ?? []).filter((t) =>
      walked === "all"
        ? true
        : walked === "update"
          ? tourNeedsUpdate(t)
          : walked === "map"
            ? withMap?.has(t.id)
            : (walked === "yes") === tourDone(t),
    );
    if (sortMode !== "nearest" || !here) return list;
    return [...list].sort(
      (a, b) =>
        haversineMeters(here, a.startPoint.coordinates) -
        haversineMeters(here, b.startPoint.coordinates),
    );
  }, [toursQuery.data, sortMode, here, walked, withMap]);
  // Done = walked, or every cache found (ADR-0057).
  const walkedCount = (toursQuery.data ?? []).filter(tourDone).length;
  const needsUpdateCount = (toursQuery.data ?? []).filter(
    tourNeedsUpdate,
  ).length;
  const withMapCount = (toursQuery.data ?? []).filter((t) =>
    withMap?.has(t.id),
  ).length;
  // How each walked tour's latest outing went (found / not found / skipped).
  const outingsQuery = useQuery({
    queryKey: WALK_OUTINGS_KEY,
    queryFn: () => fetchWalkOutings(),
    enabled: online && walkedCount > 0,
  });
  const outingOf = useMemo(
    () => new Map((outingsQuery.data ?? []).map((o) => [o.tourId, o])),
    [outingsQuery.data],
  );
  const totalCount = toursQuery.data?.length ?? 0;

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

  // While one is sent its buttons are only `aria-disabled`: a button that is
  // really off loses the keyboard focus, just when "Retry" may follow.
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
  /**
   * The map of the tour in this row is being removed. The keyboard focus stays in
   * the list when that takes away the row, or offline its only map button.
   */
  const keepFocus = (i: number) => {
    if (walked !== "map" && online) return;
    const all = rows.current?.children;
    const row = walked === "map" ? (all?.[i + 1] ?? all?.[i - 1]) : all?.[i];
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
              className={`tours-sort__btn${sortMode === "recent" ? " tours-sort__btn--on" : ""}`}
              onClick={() => setSortMode("recent")}
            >
              Recent
            </button>
            <button
              type="button"
              className={`tours-sort__btn${sortMode === "nearest" ? " tours-sort__btn--on" : ""}`}
              onClick={() => {
                if (here) setSortMode("nearest");
                else location.enable();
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
          </div>
          <div className="tours-sort" role="group" aria-label="Show">
            <span className="tours-sort__label">Show</span>
            {(
              [
                ["all", "All", totalCount],
                ["yes", "Done", walkedCount],
                ["no", "To do", totalCount - walkedCount],
                ...(needsUpdateCount > 0 || walked === "update"
                  ? ([["update", "Needs update", needsUpdateCount]] as const)
                  : []),
                ...(withMapCount > 0 || walked === "map"
                  ? ([["map", OFFLINE_MAP, withMapCount]] as const)
                  : []),
              ] as const
            ).map(([value, label, n]) => (
              <button
                key={value}
                ref={walked === value ? shownChoice : undefined}
                type="button"
                aria-pressed={walked === value}
                className={`tours-sort__btn${walked === value ? " tours-sort__btn--on" : ""}`}
                onClick={() => showWalked(value)}
              >
                {label} ({n})
              </button>
            ))}
          </div>
          {sortedTours.length === 0 && (
            <p className="muted tours-empty">
              {walked === "yes"
                ? "None of your tours is done yet."
                : walked === "update"
                  ? "All caches in your tours are still there."
                  : walked === "map"
                    ? "No tour has an offline map."
                    : "Every tour is done."}
            </p>
          )}
          <ul className="tours-list" ref={rows}>
            {sortedTours.map((tour, i) => (
              <li key={tour.id} className="tours-list__item">
                {tour.hasPreview ? (
                  <img
                    className="tours-list__thumb"
                    src={tourPreviewUrl(tour.id)}
                    alt=""
                    loading="lazy"
                    onClick={() => onOpen(tour)}
                  />
                ) : (
                  <div
                    className="tours-list__thumb tours-list__thumb--placeholder"
                    onClick={() => onOpen(tour)}
                    title="No map preview captured yet"
                    aria-hidden="true"
                  >
                    <ImageOff size={22} />
                  </div>
                )}
                <div className="tours-list__main">
                  <span className="tours-list__name">{tour.name}</span>
                  <span className="tours-list__meta">
                    {tour.cacheCount} caches · {km(tour.totalMeters)} ·{" "}
                    {formatMinutes(tour.totalSeconds / 60)} walking ·{" "}
                    {formatDate(tour.createdAt)}
                    {distanceTo(tour) != null && (
                      <span className="badge badge--distance">
                        <LocateFixed size={11} aria-hidden="true" />{" "}
                        {away(distanceTo(tour)!)}
                      </span>
                    )}
                    {tour.isShared && (
                      <span className="badge badge--shared">shared</span>
                    )}
                    {tour.origin === "adhoc" && (
                      <span
                        className="badge badge--adhoc"
                        title="Made from an imported walk that matched none of your tours"
                      >
                        ad hoc
                      </span>
                    )}
                    {tour.walkCount > 0 && tour.lastWalkedAt && (
                      <span className="badge badge--walked">
                        walked {tour.walkedDays}×, last{" "}
                        {formatDate(tour.lastWalkedAt)}
                      </span>
                    )}
                    <FindBadge tour={tour} />
                    <UnavailableBadges tour={tour} />
                  </span>
                  {outingOf.has(tour.id) && (
                    <span className="tours-list__outing">
                      Last walk: {outingLine(outingOf.get(tour.id)!)}
                    </span>
                  )}
                  <TourMapLine
                    tourId={tour.id}
                    name={tour.name}
                    meters={tour.totalMeters}
                    onRemove={() => keepFocus(i)}
                  />
                  {hasFailed(tour) && (
                    <p className="auth-error" role="alert">
                      {failed?.text}
                      {online && !failed?.final && " Retry."}
                    </p>
                  )}
                </div>
                <div className="tours-list__actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => onOpen(tour)}
                  >
                    Open
                  </button>
                  <a
                    className="icon-btn"
                    href={parkingNavTarget(tour.startPoint).href}
                    {...(parkingNavTarget(tour.startPoint).external
                      ? { target: "_blank", rel: "noreferrer" }
                      : {})}
                    aria-label={`Navigate to the start of ${tour.name}`}
                    title="Navigate to the tour start (opens your maps app)"
                  >
                    <Navigation size={18} aria-hidden="true" />
                  </a>
                  {tour.isShared ? (
                    <>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onShare(tour)}
                        disabled={!online}
                        aria-disabled={shareMutation.isPending}
                        aria-label={`Copy share link for ${tour.name}`}
                        title={
                          online ? "Copy share link" : "Needs a connection."
                        }
                      >
                        <Link2 size={18} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onUnshare(tour)}
                        disabled={!online}
                        aria-disabled={unshareMutation.isPending}
                        aria-label={`Stop sharing ${tour.name}`}
                        title={online ? "Stop sharing" : "Needs a connection."}
                      >
                        <Link2Off size={18} aria-hidden="true" />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => onShare(tour)}
                      disabled={!online}
                      aria-disabled={shareMutation.isPending}
                      aria-label={`Share ${tour.name}`}
                      title={
                        online
                          ? "Create a read-only share link"
                          : "Sharing needs a connection."
                      }
                    >
                      <Share2 size={18} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() =>
                      setWalkImport({ tour: { id: tour.id, name: tour.name } })
                    }
                    disabled={!online}
                    aria-label={`Import a walk of ${tour.name}`}
                    title={
                      online
                        ? "Import your recorded walk of this tour"
                        : "Importing needs a connection."
                    }
                  >
                    <Footprints size={18} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => onRename(tour)}
                    disabled={!online}
                    aria-label={`Rename ${tour.name}`}
                    title={online ? "Rename" : "Renaming needs a connection."}
                  >
                    <Pencil size={18} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger"
                    onClick={() => onDelete(tour)}
                    disabled={!online}
                    aria-disabled={deleteMutation.isPending}
                    aria-label={`Delete ${tour.name}`}
                    title={online ? "Delete" : "Deleting needs a connection."}
                  >
                    <Trash2 size={18} aria-hidden="true" />
                  </button>
                </div>
              </li>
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

/**
 * The tour's archived / gone caches (ADR-0056): a warning on a tour still to
 * walk (it needs an update), a plain note on a walked one, and a soft note
 * for caches that are only disabled.
 */
function UnavailableBadges({ tour }: { tour: SavedTourSummary }) {
  const dead = deadCachesLabel(tour.unavailableCaches);
  const disabled = disabledCachesLabel(tour.unavailableCaches);
  const update = tourNeedsUpdate(tour);
  return (
    <>
      {dead && (
        <span
          className={`badge ${update ? "badge--warn" : "badge--muted"}`}
          title={
            update
              ? "Open the tour to replan it without them, or delete it"
              : "Archived or removed since you walked this tour"
          }
        >
          {update && <TriangleAlert size={11} aria-hidden="true" />} {dead}
        </span>
      )}
      {disabled && (
        <span
          className="badge badge--muted"
          title="The owner disabled them for now; they often come back"
        >
          {disabled}
        </span>
      )}
    </>
  );
}

/**
 * How many caches a tour still has to find (ADR-0057) — a walk may not have
 * been recorded, or caches were found another day. "All found" when nothing
 * is left; nothing on a walked tour (its walk says how it went).
 */
function FindBadge({ tour }: { tour: SavedTourSummary }) {
  if (tourAllFound(tour))
    return (
      <span
        className="badge badge--walked"
        title="Every cache is found, though no walk is recorded"
      >
        all found
      </span>
    );
  if (tourDone(tour)) return null;
  return (
    <span className="badge badge--tofind">
      {tour.stillToFind} of {tour.cacheCount} still to find
    </span>
  );
}
