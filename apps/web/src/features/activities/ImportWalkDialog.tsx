// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useMemo, useState, type JSX } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ActivityPreview,
  CreatedActivity,
  VisitOutcome,
} from "@gctp/shared/activities";
import {
  fetchPrivacyStatus,
  grantConsent,
  importWalk,
  previewWalk,
} from "../../lib/api.js";
import { PRIVACY_STATUS_KEY } from "../privacy/PrivacySection.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import {
  OUTCOME_LABEL,
  formatDuration,
  km,
  tourWalksKey,
  visitLabel,
  walkDate,
  walkErrorMessage,
} from "./walk-format.js";

const NEW_TOUR = "new";
/** A match at least this good is preselected. */
const PRESELECT_OVERLAP = 0.5;

export interface ImportWalkDialogProps {
  /** Opened from a saved tour: that tour is preselected. */
  tour?: { id: string; name: string } | null;
  onClose: () => void;
  onImported?: (created: CreatedActivity) => void;
}

/**
 * Import a recorded walk (FR-A1–FR-A5, ADR-0044): pick a GPX, see what the
 * server read (distance, time, caches visited, tours it matches), choose the
 * tour and each cache's outcome, and store it — asking for the walks consent
 * the first time.
 */
export function ImportWalkDialog({
  tour = null,
  onClose,
  onImported,
}: ImportWalkDialogProps): JSX.Element {
  const online = useOnline();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [tourChoice, setTourChoice] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<number, VisitOutcome>>({});
  const [agreed, setAgreed] = useState(false);
  const privacy = useQuery({
    queryKey: PRIVACY_STATUS_KEY,
    queryFn: fetchPrivacyStatus,
  });
  const consented =
    privacy.data?.consents.some((c) => c.purpose === "walks" && c.granted) ??
    false;

  const preview = useMutation({
    mutationFn: previewWalk,
    onSuccess: (p: ActivityPreview) => {
      const best = p.matches[0];
      setTourChoice(
        tour?.id ??
          (best && best.overlap >= PRESELECT_OVERLAP ? best.tourId : NEW_TOUR),
      );
      setOutcomes(
        Object.fromEntries(p.visits.map((v) => [v.cacheId, v.suggested])),
      );
    },
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!file || !tourChoice) throw new Error("nothing to save");
      if (!consented) await grantConsent("walks");
      return importWalk(
        file,
        tourChoice === NEW_TOUR ? null : tourChoice,
        Object.entries(outcomes).map(([cacheId, outcome]) => ({
          cacheId: Number(cacheId),
          outcome,
        })),
      );
    },
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ["tours"] });
      void qc.invalidateQueries({ queryKey: ["tour-footprints"] });
      void qc.invalidateQueries({ queryKey: PRIVACY_STATUS_KEY });
      void qc.invalidateQueries({
        queryKey: tourWalksKey(created.activity.tourId),
      });
      onImported?.(created);
      onClose();
    },
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !save.isPending) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, save.isPending]);

  const p = preview.data;
  const tourOptions = useMemo(() => {
    const opts = (p?.matches ?? []).map((m) => ({
      id: m.tourId,
      name: m.name,
      note: `${Math.round(m.overlap * 100)}% of the walk on its route`,
      cacheIds: m.cacheIds as number[] | null,
    }));
    if (tour && !opts.some((o) => o.id === tour.id))
      opts.unshift({
        id: tour.id,
        name: tour.name,
        note: "the tour you opened",
        cacheIds: null,
      });
    return opts;
  }, [p, tour]);
  const chosen = tourOptions.find((o) => o.id === tourChoice) ?? null;
  const inTour = (cacheId: number) =>
    !chosen?.cacheIds || chosen.cacheIds.includes(cacheId);
  const visitedInTour = chosen?.cacheIds
    ? (p?.visits ?? []).filter(
        (v) => !v.passed && chosen.cacheIds!.includes(v.cacheId),
      ).length
    : null;

  return (
    <div className="about-backdrop" role="presentation">
      <div
        className="about-dialog share-import walk-import"
        role="dialog"
        aria-modal="true"
        aria-labelledby="walk-import-title"
      >
        <header className="about-dialog__header">
          <h2 id="walk-import-title">Import a walk</h2>
          {!save.isPending && (
            <button type="button" onClick={onClose} aria-label="Close">
              ✕
            </button>
          )}
        </header>

        <label className="walk-import__file">
          <span>
            A recorded walk as GPX — in Garmin Connect (web): open the activity,
            ⚙ → <em>Export to GPX</em>.
          </span>
          <input
            type="file"
            accept=".gpx,application/gpx+xml"
            disabled={!online || preview.isPending || save.isPending}
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              preview.reset();
              save.reset();
              if (f) preview.mutate(f);
            }}
          />
        </label>
        {!online && <p className="muted">Importing needs a connection.</p>}
        {preview.isPending && <p className="muted">Reading the walk…</p>}
        {preview.isError && (
          <p className="auth-error" role="alert">
            {walkErrorMessage(preview.error)}
          </p>
        )}

        {p && (
          <div className="walk-import__body">
            <p className="walk-import__summary">
              <strong>{p.name ?? "Walk"}</strong> · {walkDate(p.startedAt)}
              <br />
              {km(p.meters)} · {formatDuration(p.seconds)}
              {p.movingKmh !== null && <> · {p.movingKmh} km/h walking</>}
            </p>

            <fieldset className="walk-import__tours">
              <legend>Tour</legend>
              {tourOptions.map((o) => (
                <label key={o.id} className="checkbox">
                  <input
                    type="radio"
                    name="walk-tour"
                    checked={tourChoice === o.id}
                    onChange={() => setTourChoice(o.id)}
                  />
                  <span>
                    {o.name} <small className="muted">— {o.note}</small>
                  </span>
                </label>
              ))}
              <label className="checkbox">
                <input
                  type="radio"
                  name="walk-tour"
                  checked={tourChoice === NEW_TOUR}
                  onChange={() => setTourChoice(NEW_TOUR)}
                />
                <span>
                  A new ad hoc tour from this walk
                  {tourOptions.length === 0 && (
                    <small className="muted">
                      {" "}
                      — none of your tours follows this walk
                    </small>
                  )}
                </span>
              </label>
            </fieldset>

            <h3 className="walk-import__heading">
              Caches on the walk
              {visitedInTour !== null && chosen?.cacheIds && (
                <small className="muted">
                  {" "}
                  · visited {visitedInTour} of {chosen.cacheIds.length} in this
                  tour
                </small>
              )}
            </h3>
            {p.visits.length === 0 ? (
              <p className="muted">
                The walk came within 40 m of none of your caches.
              </p>
            ) : (
              <ul className="walk-visits">
                {p.visits.map((v) => (
                  <li key={v.cacheId} className="walk-visits__row">
                    <span className="walk-visits__cache">
                      <strong>{v.code}</strong> {v.name}
                      <small className="muted">
                        {" "}
                        · {visitLabel(v)}
                        {!inTour(v.cacheId) && " · not in this tour"}
                      </small>
                    </span>
                    <select
                      aria-label={`Outcome for ${v.code}`}
                      value={outcomes[v.cacheId] ?? v.suggested}
                      onChange={(e) =>
                        setOutcomes((o) => ({
                          ...o,
                          [v.cacheId]: e.target.value as VisitOutcome,
                        }))
                      }
                    >
                      {(["found", "dnf", "skipped"] as const).map((k) => (
                        <option key={k} value={k}>
                          {OUTCOME_LABEL[k]}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
            )}

            {!consented && (
              <div className="walk-import__consent">
                <p>
                  Storing walks needs your consent: GCTP keeps the walk's
                  timestamped positions, your time at each cache and the
                  statistics from them — only for you. Withdraw it any time in
                  Account → Privacy; your walks are then deleted. See the{" "}
                  <Link to="/privacy">privacy policy</Link>.
                </p>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                  />
                  <span>I agree to GCTP storing my imported walks</span>
                </label>
              </div>
            )}

            {save.isError && (
              <p className="auth-error" role="alert">
                {walkErrorMessage(save.error)}
              </p>
            )}
            <div className="share-import__actions">
              <button type="button" onClick={onClose} disabled={save.isPending}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={
                  save.isPending ||
                  !online ||
                  !tourChoice ||
                  (!consented && !agreed) ||
                  privacy.isPending
                }
                onClick={() => save.mutate()}
              >
                {save.isPending ? "Saving…" : "Save walk"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
