// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { JSX } from "react";
import type { SkippedByTour } from "./saved-tour-footprints.js";

/**
 * *Pick a cluster*: which caches of this search discovery skips because
 * they're already in a saved tour (ADR-0038), per tour, with a link to open
 * it (ADR-0047). Renders nothing when none are skipped.
 */
export function SkippedSavedToursNote({
  total,
  tours,
  onOpen,
}: {
  total: number;
  tours: readonly SkippedByTour[];
  onOpen: (tourId: string) => void;
}): JSX.Element | null {
  if (total === 0) return null;
  const shown = tours.slice(0, 3);
  const more = tours.length - shown.length;
  return (
    <div className="skipped-saved-tours" role="note">
      {shown.map((t) => (
        <p key={t.id}>
          {t.count} {t.count === 1 ? "cache" : "caches"} skipped — already in
          saved tour “{t.name}” ·{" "}
          <button
            type="button"
            className="skipped-saved-tours__open"
            onClick={() => onOpen(t.id)}
          >
            Open
          </button>
        </p>
      ))}
      {more > 0 && (
        <p>
          …and caches in {more} more saved {more === 1 ? "tour" : "tours"}.
        </p>
      )}
      <p className="skipped-saved-tours__hint">
        To plan over them again, switch off “Skip caches already in my tours” in
        your profile.
      </p>
    </div>
  );
}
