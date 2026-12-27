// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type JSX } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Footprints, Trash2 } from "lucide-react";
import {
  compareLegs,
  outingStats,
  type ActivityDetail,
  type VisitOutcome,
} from "@gctp/shared/activities";
import type { PlanResult, TourCacheSnapshot } from "@gctp/shared/tours";
import { deleteWalk, updateWalkOutcomes } from "../../lib/api.js";
import { formatMinutes } from "../../lib/duration.js";
import {
  OUTCOME_LABEL,
  OUTCOME_RULE,
  outingLine,
  sportWords,
  km,
  tourWalksKey,
  visitLabel,
  walkDate,
} from "./walk-format.js";

export interface TourWalksProps {
  tourId: string;
  plan: PlanResult;
  caches: readonly TourCacheSnapshot[];
  walks: readonly ActivityDetail[];
  online: boolean;
  onImport: () => void;
}

/**
 * The Walks section of an opened saved tour (FR-A2/FR-A3, ADR-0044): each
 * imported walk with its totals and plan-vs-walked, its cache visits (outcomes
 * editable) and delete; plus "Import a walk".
 */
export function TourWalks({
  tourId,
  plan,
  caches,
  walks,
  online,
  onImport,
}: TourWalksProps): JSX.Element {
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: tourWalksKey(tourId) });
    void qc.invalidateQueries({ queryKey: ["tours"] });
  };
  const remove = useMutation({ mutationFn: deleteWalk, onSuccess: refresh });
  const setOutcome = useMutation({
    mutationFn: (a: {
      id: string;
      cacheId: number;
      outcome: VisitOutcome | "auto";
    }) =>
      updateWalkOutcomes(a.id, [{ cacheId: a.cacheId, outcome: a.outcome }]),
    onSuccess: refresh,
  });
  const nameOf = new Map(caches.map((c) => [c.id, c]));

  return (
    <section className="tour-walks" aria-label="Walks">
      <div className="tour-walks__head">
        <h3>Walks</h3>
        <button
          type="button"
          className="secondary"
          onClick={onImport}
          disabled={!online}
          title={
            online ? "Import a recorded walk (GPX)" : "Needs a connection."
          }
        >
          <Footprints size={14} aria-hidden="true" /> Import a walk
        </button>
      </div>
      {walks.length === 0 ? (
        <p className="muted">
          Walked this tour? Import the recorded walk to see your route on the
          map and the time at each cache.
        </p>
      ) : (
        <ul className="tour-walks__list">
          {walks.map((w) => {
            const legs = compareLegs(w.points, w.stats.visits, plan.legs);
            const words = sportWords(w.sport);
            return (
              <li key={w.id} className="tour-walks__item">
                <div className="tour-walks__row">
                  <button
                    type="button"
                    className="link-button"
                    aria-expanded={open === w.id}
                    onClick={() => setOpen(open === w.id ? null : w.id)}
                  >
                    {walkDate(w.startedAt)}
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--danger"
                    disabled={!online || remove.isPending}
                    aria-label={`Delete the ${words.noun} of ${walkDate(w.startedAt)}`}
                    title={`Delete this ${words.noun}`}
                    onClick={() => {
                      if (
                        window.confirm(
                          w.source === "garmin"
                            ? `Delete this ${words.noun}? It won't be imported from Garmin Connect again.`
                            : `Delete this ${words.noun}?`,
                        )
                      )
                        remove.mutate(w.id);
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
                <small className="muted">
                  {km(w.stats.meters)} {words.done} (planned{" "}
                  {km(plan.totals.meters)}) ·{" "}
                  {formatMinutes(w.stats.seconds / 60)}
                  {w.stats.movingKmh !== null &&
                    ` · ${w.stats.movingKmh} km/h ${words.moving}`}
                  {" · "}
                  {outingLine(outingStats(w.stats.visits))}
                </small>
                {open === w.id && (
                  <>
                    <p className="muted tour-walks__rule">{OUTCOME_RULE}</p>
                    <ul className="walk-visits">
                      {w.stats.visits.map((v) => {
                        const c = nameOf.get(v.cacheId);
                        return (
                          <li key={v.cacheId} className="walk-visits__row">
                            <span className="walk-visits__cache">
                              <strong>{c?.code ?? `#${v.cacheId}`}</strong>{" "}
                              {c?.name ?? "not in this tour"}
                              <small className="muted">
                                {" "}
                                · {visitLabel(v)}
                              </small>
                            </span>
                            <select
                              aria-label={`Outcome for ${c?.code ?? v.cacheId}`}
                              value={
                                v.outcomeBy === "user" ? v.outcome : "auto"
                              }
                              disabled={!online || setOutcome.isPending}
                              onChange={(e) =>
                                setOutcome.mutate({
                                  id: w.id,
                                  cacheId: v.cacheId,
                                  outcome: e.target.value as
                                    | VisitOutcome
                                    | "auto",
                                })
                              }
                            >
                              <option value="auto">
                                {v.outcomeBy === "auto"
                                  ? `${OUTCOME_LABEL[v.outcome]} (from sync)`
                                  : "From sync"}
                              </option>
                              {(["found", "dnf", "skipped"] as const).map(
                                (k) => (
                                  <option key={k} value={k}>
                                    {OUTCOME_LABEL[k]}
                                  </option>
                                ),
                              )}
                            </select>
                          </li>
                        );
                      })}
                    </ul>
                    {legs.length > 0 && (
                      <details className="tour-walks__legs">
                        <summary>Planned vs walked, per leg</summary>
                        <ul>
                          {legs.map((l) => (
                            <li key={`${l.fromCacheId}-${l.toCacheId}`}>
                              {nameOf.get(l.fromCacheId)?.code} →{" "}
                              {nameOf.get(l.toCacheId)?.code}:{" "}
                              {Math.round(l.walkedMeters)} m walked,{" "}
                              {Math.round(l.plannedMeters)} m planned ·{" "}
                              {formatMinutes(l.walkedSeconds / 60)}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
