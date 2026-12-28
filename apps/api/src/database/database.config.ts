// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ConfigService } from "@nestjs/config";

/** The database password of infra/.env.example. */
export const EXAMPLE_DB_PASSWORD = "gctp-dev";

function passwordIn(url: string): string | null {
  try {
    return decodeURIComponent(new URL(url).password);
  } catch {
    return null; // not written as a URL, so not the example either
  }
}

/**
 * The database address. A production API doesn't start with the example
 * password. The errors never hold the address: it contains the password.
 */
export function loadDatabaseUrl(config: ConfigService): string {
  const url = config.get<string>("DATABASE_URL");
  if (!url) {
    throw new Error("DATABASE_URL is not set. See infra/.env.example.");
  }
  if (
    config.get<string>("NODE_ENV") === "production" &&
    passwordIn(url) === EXAMPLE_DB_PASSWORD
  ) {
    throw new Error(
      "The database still has the example password. Change it in Postgres " +
        "first, then in POSTGRES_PASSWORD and DATABASE_URL in infra/.env. " +
        "See docs/sdlc/release-and-deploy.md.",
    );
  }
  return url;
}
