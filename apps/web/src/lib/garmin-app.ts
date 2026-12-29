// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The Garmin app's page in the Connect IQ Store, from the public build arg
 * `VITE_GARMIN_APP_URL` (FR-D1). Each deployment has its own app, so the link
 * is never in the code. Null when unset: the site then doesn't mention the store.
 */
export const GARMIN_APP_URL =
  import.meta.env.VITE_GARMIN_APP_URL?.trim() || null;
