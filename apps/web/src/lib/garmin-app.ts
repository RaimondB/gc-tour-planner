// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Where to get the Garmin app, from the public build arg `VITE_GARMIN_APP_URL`
 * (FR-D1.7). Each deployment has its own app, so the link is never in the code.
 * Unset, both are null: the site then doesn't mention the store.
 */
const setting = import.meta.env.VITE_GARMIN_APP_URL?.trim() || null;
const soon = setting?.toLowerCase() === "soon";

/** The app's page in the Connect IQ Store. */
export const GARMIN_APP_URL = soon ? null : setting;

/** Shown instead of the link while the app waits for approval ("soon"). */
export const GARMIN_APP_NOTE = soon
  ? "The app is waiting for Garmin's approval. The link appears here as soon as it's in the store."
  : null;
