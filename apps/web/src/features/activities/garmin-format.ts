// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  EXPIRY_REMINDER_DAYS,
  type GarminConnection,
  type GarminProblem,
  type SyncResult,
} from "@gctp/shared/garmin";
import { ApiError } from "../../lib/api.js";

/** Where a Garmin Connect user creates a Personal API key. */
export const GARMIN_KEY_PAGE =
  "https://connect.garmin.com/app/settings/personalApiToken";

const DAY_MS = 24 * 60 * 60 * 1000;

const PROBLEM: Record<GarminProblem, string> = {
  key_rejected:
    "Garmin no longer accepts your key (it was deleted or replaced). Create a new key and connect it again.",
  key_expired:
    "Your Garmin key has expired. Create a new key at Garmin and connect it again.",
  garmin_unavailable:
    "Garmin didn't answer the last check; GCTP tries again on the next run.",
};

export function problemMessage(problem: GarminProblem): string {
  return PROBLEM[problem];
}

/** "Expires in 3 days" reminder, or null when far off, unknown or already expired. */
export function expiryReminder(
  conn: Pick<GarminConnection, "expiresAt" | "expired">,
  now: Date = new Date(),
): string | null {
  if (!conn.expiresAt || conn.expired) return null;
  const left = Math.ceil((Date.parse(conn.expiresAt) - now.getTime()) / DAY_MS);
  if (left > EXPIRY_REMINDER_DAYS) return null;
  const when =
    left <= 0 ? "today" : left === 1 ? "tomorrow" : `in ${left} days`;
  return `Your Garmin key expires ${when}. Create a new key at Garmin and connect it here to keep importing walks.`;
}

export function syncResultMessage(r: SyncResult): string {
  if (r.problem) return problemMessage(r.problem);
  if (r.imported === 0) return "No new walks.";
  return r.imported === 1
    ? "1 new walk imported."
    : `${r.imported} new walks imported.`;
}

function errorCode(err: ApiError): string | null {
  try {
    const body = JSON.parse(err.body) as { code?: unknown };
    return typeof body.code === "string" ? body.code : null;
  } catch {
    return null;
  }
}

export function garminErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError))
    return "Something went wrong — check your connection and try again.";
  const code = errorCode(err);
  if (code === "key_rejected" || err.status === 422)
    return "Garmin didn't accept this key. Check that you copied all of it, or create a new one.";
  if (code === "walks_consent_required")
    return "Importing walks needs your consent to store them.";
  if (code === "not_connected" || err.status === 404)
    return "Garmin isn't connected.";
  if (code === "garmin_unavailable" || err.status === 502)
    return "Garmin isn't answering right now. Try again later.";
  if (err.status === 400) return "Paste the key and pick its lifetime.";
  return "The Garmin sync is unavailable right now. Try again later.";
}
