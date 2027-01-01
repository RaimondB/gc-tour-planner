// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { memo, type JSX } from "react";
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
  tourAllFound,
  tourDone,
  tourNeedsUpdate,
  type SavedTourSummary,
} from "@gctp/shared/tours";
import { tourPreviewUrl } from "../../lib/api.js";
import { parkingNavTarget } from "../../lib/maps.js";
import { formatMinutes } from "../../lib/duration.js";
import { TourMapLine } from "../saved-map/TourMapLine.js";
import {
  deadCachesLabel,
  disabledCachesLabel,
} from "../tours/unavailable-caches.js";

/** What can be done with a tour; `mapGoes` comes just before its map is removed. */
export type TourAction =
  | "open"
  | "share"
  | "unshare"
  | "importWalk"
  | "rename"
  | "delete"
  | "mapGoes";

function km(meters: number): string {
  return `${(meters / 1000).toFixed(1)} km`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString();
}

/**
 * One tour in the list. Only drawn again when something of this tour changes:
 * drawing a long list takes seconds on a slow phone. So give it texts and values
 * that stay the same, and an `onAction` that does too.
 */
export const TourRow = memo(function TourRow({
  tour,
  hasMap,
  distance,
  outing,
  failed,
  online,
  sharing,
  unsharing,
  deleting,
  onAction,
}: {
  tour: SavedTourSummary;
  /** Whether its map is on this device; undefined until that is known. */
  hasMap: boolean | undefined;
  /** How far the start is from the user. */
  distance: string | undefined;
  /** How the last walk went. */
  outing: string | undefined;
  /** The change that failed. */
  failed: string | undefined;
  online: boolean;
  sharing: boolean;
  unsharing: boolean;
  deleting: boolean;
  onAction: (action: TourAction, tour: SavedTourSummary) => void;
}): JSX.Element {
  const nav = parkingNavTarget(tour.startPoint);
  return (
    <li className="tours-list__item">
      {tour.hasPreview ? (
        <img
          className="tours-list__thumb"
          src={tourPreviewUrl(tour.id)}
          alt=""
          loading="lazy"
          onClick={() => onAction("open", tour)}
        />
      ) : (
        <div
          className="tours-list__thumb tours-list__thumb--placeholder"
          onClick={() => onAction("open", tour)}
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
          {distance && (
            <span className="badge badge--distance">
              <LocateFixed size={11} aria-hidden="true" /> {distance}
            </span>
          )}
          {tour.isShared && <span className="badge badge--shared">shared</span>}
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
              walked {tour.walkedDays}×, last {formatDate(tour.lastWalkedAt)}
            </span>
          )}
          <FindBadge tour={tour} />
          <UnavailableBadges tour={tour} />
        </span>
        {outing && (
          <span className="tours-list__outing">Last walk: {outing}</span>
        )}
        <TourMapLine
          tourId={tour.id}
          name={tour.name}
          meters={tour.totalMeters}
          hasMap={hasMap}
          onRemove={() => onAction("mapGoes", tour)}
        />
        {failed && (
          <p className="auth-error" role="alert">
            {failed}
          </p>
        )}
      </div>
      <div className="tours-list__actions">
        <button
          type="button"
          className="primary"
          onClick={() => onAction("open", tour)}
        >
          Open
        </button>
        <a
          className="icon-btn"
          href={nav.href}
          {...(nav.external ? { target: "_blank", rel: "noreferrer" } : {})}
          aria-label={`Navigate to the start of ${tour.name}`}
          title="Navigate to the tour start (opens your maps app)"
        >
          <Navigation size={18} aria-hidden="true" />
        </a>
        {/* While one is sent its buttons are only `aria-disabled`: a button that
            is really off loses the keyboard focus, just when "Retry" may follow. */}
        {tour.isShared ? (
          <>
            <button
              type="button"
              className="icon-btn"
              onClick={() => onAction("share", tour)}
              disabled={!online}
              aria-disabled={sharing}
              aria-label={`Copy share link for ${tour.name}`}
              title={online ? "Copy share link" : "Needs a connection."}
            >
              <Link2 size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => onAction("unshare", tour)}
              disabled={!online}
              aria-disabled={unsharing}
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
            onClick={() => onAction("share", tour)}
            disabled={!online}
            aria-disabled={sharing}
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
          onClick={() => onAction("importWalk", tour)}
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
          onClick={() => onAction("rename", tour)}
          disabled={!online}
          aria-label={`Rename ${tour.name}`}
          title={online ? "Rename" : "Renaming needs a connection."}
        >
          <Pencil size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--danger"
          onClick={() => onAction("delete", tour)}
          disabled={!online}
          aria-disabled={deleting}
          aria-label={`Delete ${tour.name}`}
          title={online ? "Delete" : "Deleting needs a connection."}
        >
          <Trash2 size={18} aria-hidden="true" />
        </button>
      </div>
    </li>
  );
});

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
