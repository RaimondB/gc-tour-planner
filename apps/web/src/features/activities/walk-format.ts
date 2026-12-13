// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { formatDuration, type ResolvedOutcome } from "@gctp/shared/activities";
import { ApiError } from "../../lib/api.js";

export const OUTCOME_LABEL: Record<ResolvedOutcome, string> = {
  found: "Found",
  dnf: "Didn't find",
  skipped: "Skipped",
  pending: "Not synced yet",
};

/** How outcomes are worked out — shown in the import dialog and Walks section. */
export const OUTCOME_RULE =
  "Found or skipped follows your next cache or Adventure Lab sync: a cache you found since the walk began counts as found, the rest as skipped. Didn't find is never in the synced data — set it yourself.";

export const km = (m: number) => `${(m / 1000).toFixed(1)} km`;
export { formatDuration };

/** Minutes at a cache, or "walked past". */
export function visitLabel(v: {
  arriveS: number;
  leaveS: number;
  passed: boolean;
}): string {
  return v.passed
    ? "walked past"
    : `${Math.max(1, Math.round((v.leaveS - v.arriveS) / 60))} min`;
}

export function walkDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** The server's message for a 400, or a generic line. */
export function walkErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 400) {
      try {
        const body = JSON.parse(err.body) as { message?: unknown };
        if (typeof body.message === "string") return body.message;
      } catch {
        /* not JSON */
      }
      return "This file couldn't be read as a walk.";
    }
    if (err.status === 413) return "This file is too large.";
  }
  return "Something went wrong — check your connection and try again.";
}

export const tourWalksKey = (tourId: string | null) =>
  ["tour-walks", tourId] as const;
