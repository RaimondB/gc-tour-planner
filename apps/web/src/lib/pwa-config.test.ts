// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// @vitest-environment node

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCOUNT_CACHES } from "./local-data.js";
import {
  NAVIGATE_FALLBACK_DENYLIST,
  SHARE_TARGET,
  SHARE_TARGET_SW,
} from "./pwa-config.js";

const denied = (path: string) =>
  NAVIGATE_FALLBACK_DENYLIST.some((re) => re.test(path));

const NGINX = readFileSync(
  new URL("../../../../infra/nginx.conf", import.meta.url),
  "utf8",
);

describe("SW navigateFallback denylist", () => {
  it.each([
    "/api/auth/google",
    "/cdn-cgi/access/authorized",
    "/_gpx/x/a.gpx",
    "/share-target",
  ])("never serves the SPA shell for %s", (path) =>
    expect(denied(path)).toBe(true),
  );

  it.each(["/", "/tours", "/shared/abc", "/share-targets-page"])(
    "still serves the SPA shell for %s",
    (path) => expect(denied(path)).toBe(false),
  );
});

describe("Web Share Target (FR-I21)", () => {
  it("posts multipart files to /share-target", () => {
    expect(SHARE_TARGET).toMatchObject({
      action: "/share-target",
      method: "POST",
      enctype: "multipart/form-data",
    });
    expect(SHARE_TARGET.params.files[0]!.name).toBe("files");
  });

  it("accepts GPX and zip by extension and MIME", () => {
    expect(SHARE_TARGET.params.files[0]!.accept).toEqual(
      expect.arrayContaining([
        ".gpx",
        ".zip",
        "application/gpx+xml",
        "application/zip",
      ]),
    );
  });

  it("imports the share handler the nginx config keeps revalidating", () => {
    expect(SHARE_TARGET_SW).toBe("/share-target-sw.js");
    expect(NGINX).toMatch(
      /location = \/share-target-sw\.js \{\s*add_header Cache-Control "no-cache";/,
    );
  });

  it("has an nginx fallback for a share POST no SW answered", () => {
    expect(NGINX).toMatch(
      /location = \/share-target \{[^}]*return 303 \/\?share=failed;/,
    );
  });
});

const VITE = readFileSync(
  new URL("../../vite.config.ts", import.meta.url),
  "utf8",
);

it("the app is stored with the symbols of the saved map, a picture and a json (FR-W9)", () => {
  const types = /globPatterns: \["\*\*\/\*\.\{(.*)\}"\]/.exec(VITE)?.[1];
  expect(types?.split(",")).toEqual(expect.arrayContaining(["png", "json"]));
});

describe("saved-tour reads in the service worker", () => {
  it("are network-first: fresh online, the cached answer only offline", () => {
    // Stale-while-revalidate answered every list with the previous response:
    // after a deploy "walked 0×" (a field the old answer lacked), after a
    // sync or delete the list one step behind (2026-12-14).
    expect(VITE).toMatch(
      /handler: "NetworkFirst",\s*options: \{\s*cacheName: "saved-tours",\s*networkTimeoutSeconds: \d+,/,
    );
    expect(VITE).not.toMatch(/StaleWhileRevalidate/);
  });

  it("and the session check only store answers of the current account", () => {
    for (const name of ACCOUNT_CACHES)
      expect(VITE).toMatch(
        new RegExp(
          `cacheName: "${name}",\\s*networkTimeoutSeconds: \\d+,(\\s*//.*)*\\s*plugins: \\[dropAnswersOfOlderEpoch[,\\]]`,
        ),
      );
  });

  it("never answers the live session check (`/auth/me/`) from a cache", () => {
    // Sending unsent finds relies on the server's own answer (FR-W8).
    expect(VITE).toContain('url.pathname === "/api/auth/me"');
    const tours = /\/\^(.+)\$\/\.test\(/.exec(VITE)![1]!;
    expect(new RegExp(`^${tours}$`).test("/api/auth/me/")).toBe(false);
  });
});
