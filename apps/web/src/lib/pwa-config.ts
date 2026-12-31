// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Service-worker / manifest config shared by vite.config.ts and its tests.
 * SW and WebAPK behaviour isn't reachable in jsdom, so the config itself is
 * what the tests lock (skill frontend-pwa-offline).
 */

/**
 * Navigations the SW must never answer with the SPA shell: paths the origin,
 * the edge or the SW itself own (ADR-0029 rule 1). Add any new one here.
 */
export const NAVIGATE_FALLBACK_DENYLIST: RegExp[] = [
  /^\/api\//,
  /^\/cdn-cgi\//,
  /^\/_gpx\//,
  /^\/share-target(\/|$)/,
  // Files, such as a picture opened on its own: no page has an extension or a
  // name that starts with a dot. The files stored up front still open offline.
  // Workbox adds the query to the path, and a page's query may have dots.
  /^[^?]*(\/\.|\.[a-z0-9]+(\?|$))/i,
];

/**
 * The built files that every browser and installed app downloads up front, to
 * work offline. png and json: also the saved map's symbols
 * (`public/map-symbols`). Not webp and jpg: those are the welcome page's
 * pictures, 500 KB that someone who has the app doesn't need. Offline that page
 * shows their descriptions.
 */
export const PRECACHE_FILES = "**/*.{js,css,html,svg,png,ico,woff2,json}";

/** Loaded into the generated SW via `workbox.importScripts`. */
export const SHARE_TARGET_SW = "/share-target-sw.js";

/**
 * FR-I21 / ADR-0042 — Web Share Target. Android shows GCTP in the share sheet
 * for these types/extensions; the files arrive as the `files` form field.
 */
export const SHARE_TARGET: {
  action: string;
  method: "POST";
  enctype: string;
  params: { files: { name: string; accept: string[] }[] };
} = {
  action: "/share-target",
  method: "POST",
  enctype: "multipart/form-data",
  params: {
    files: [
      {
        name: "files",
        accept: [
          ".gpx",
          ".zip",
          "application/gpx+xml",
          "application/zip",
          "application/x-zip-compressed",
        ],
      },
    ],
  },
};
