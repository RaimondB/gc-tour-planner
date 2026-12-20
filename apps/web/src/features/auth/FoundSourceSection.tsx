// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type JSX } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FoundSource } from "@gctp/shared/auth";
import { fetchProfile, updateProfile } from "../../lib/api.js";
import { useOnline } from "../shell/ConnectivityProvider.js";
import { PROFILE_KEY } from "./use-profile.js";

const OPTIONS: { value: FoundSource; label: string; hint: string }[] = [
  {
    value: "gctp",
    label: "GCTP found status",
    hint: "Your geocaching.com finds and Adventure Lab progress, plus the caches you mark found here.",
  },
  {
    value: "official",
    label: "Official only",
    hint: "Only your geocaching.com finds (from a My Finds import) and Adventure Lab progress. Caches you mark found here don't count.",
  },
];

/**
 * Account → which finds count as found (ADR-0057). One choice for the whole
 * app: found caches on the map, which caches discovery leaves out, and how
 * many caches a tour still has to find.
 */
export function FoundSourceSection(): JSX.Element {
  const online = useOnline();
  const qc = useQueryClient();
  const profile = useQuery({
    queryKey: PROFILE_KEY,
    queryFn: fetchProfile,
    enabled: online,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = profile.data?.foundSource ?? "gctp";

  const choose = async (next: FoundSource) => {
    if (next === value) return;
    setSaving(true);
    setError(null);
    try {
      const res = await updateProfile({ foundSource: next });
      qc.setQueryData(PROFILE_KEY, res);
      // Every found flag and tour count follows the choice.
      void qc.invalidateQueries();
    } catch {
      setError("Couldn't save the choice. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="auth-card" aria-labelledby="found-source-title">
      <h2 id="found-source-title" className="auth-card__title">
        Found status
      </h2>
      <p className="auth-card__subtitle">
        Which finds count as found everywhere in GCTP: found caches on the map,
        which caches planning leaves out, and how many caches a tour still has
        to find.
      </p>
      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
      <fieldset
        className="found-source"
        disabled={saving || !online}
        aria-labelledby="found-source-title"
      >
        {OPTIONS.map((o) => (
          <label key={o.value} className="found-source__option">
            <input
              type="radio"
              name="found-source"
              value={o.value}
              checked={value === o.value}
              onChange={() => void choose(o.value)}
            />
            <span>
              <strong>{o.label}</strong>
              <small className="auth-field__hint">{o.hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
    </section>
  );
}
