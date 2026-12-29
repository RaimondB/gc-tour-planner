// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEVICE_ITEMS, deviceKey } from "./account-storage.js";

/**
 * New stored data gets an account by default. Adding a file here means: its
 * data carries the account's id, or holds nothing personal. Say which.
 */
const STORES: Record<string, Record<string, string>> = {
  "localStorage|sessionStorage": {
    "lib/account-storage.ts": "the module itself",
  },
  indexedDB: {
    "lib/local-data.ts": "only removes",
    "lib/saved-map-store.ts": "maps are stored under `[account, tour]`",
    "lib/tour-cache.ts": "tours are stored under `<account>/<tour>`",
    "lib/walk-db.ts": "the walk and the waiting finds carry a user id",
  },
  "(?<![.\\w])caches\\.(open|match|has|delete|keys)\\(": {
    "lib/account-epoch.ts":
      "the service worker's mark and notes, with the account",
    "lib/local-data.ts": "only removes",
    "lib/shared-files.ts": "each file carries the account",
    "lib/sw-download.ts": "one download, removed within a minute",
  },
  "document\\.cookie": { "lib/api.ts": "reads the security token" },
};

describe("every store is known", () => {
  const src = fileURLToPath(new URL("..", import.meta.url));
  const files = (readdirSync(src, { recursive: true }) as string[])
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .filter((f) => f !== "lib/fake-cache-storage.ts")
    .map((f) => ({
      f,
      // Comments may name a store.
      code: readFileSync(src + f, "utf8").replace(
        /\/\*[\s\S]*?\*\/|(^|\s)\/\/.*/g,
        "",
      ),
    }));

  it.each(Object.entries(STORES))("%s", (store, known) => {
    const used = files
      .filter(({ code }) => new RegExp(store).test(code))
      .map(({ f }) => f);
    expect(used.sort()).toEqual(Object.keys(known).sort());
  });

  it("the device's own items are few, and none says where someone was", () => {
    // Anything with a place, tour, cache or personal choice is the account's.
    expect(DEVICE_ITEMS.map(deviceKey)).toEqual([
      "gctp:mapdebug",
      "gctp:reticle-hint-seen",
      "gctp:ui:sheet-snap",
    ]);
  });

  it("the service worker's caches", () => {
    const vite = readFileSync(`${src}../vite.config.ts`, "utf8");
    const names = [...vite.matchAll(/cacheName: "([^"]+)"/g)].map((m) => m[1]);
    // The last two: per account, and the identity itself (removed with it).
    expect(names).toEqual(["gpx-downloads", "saved-tours", "auth-me"]);
    expect(vite).toMatch(
      /cacheName: "saved-tours",[^}]*plugins: \[dropAnswersOfOlderEpoch, keepAnswersPerAccount\]/,
    );
    expect(vite).toMatch(
      /cacheName: "auth-me",[^}]*plugins: \[dropAnswersOfOlderEpoch, markStoredAnswer\]/,
    );
    expect(vite).toMatch(
      /delete-account",\s*method: "POST",[^}]*plugins: \[noteDeletedAccount\]/,
    );
  });
});
