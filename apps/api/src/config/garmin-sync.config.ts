// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ConfigService } from "@nestjs/config";

/** The sync service's base URL and token; either null → the feature is off. */
export function loadGarminSyncConfig(config: ConfigService): {
  url: string | null;
  token: string | null;
} {
  const url = config.get<string>("GARMIN_SYNC_URL")?.trim();
  const token = config.get<string>("GARMIN_SYNC_TOKEN")?.trim();
  return {
    url: url ? url.replace(/\/+$/, "") : null,
    token: token && token.length >= 32 ? token : null,
  };
}
